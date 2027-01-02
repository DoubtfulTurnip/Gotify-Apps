package com.github.gotify.service

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.preference.PreferenceManager
import com.github.gotify.BuildConfig
import com.github.gotify.CoilInstance
import com.github.gotify.InboxPreferences
import com.github.gotify.MarkwonFactory
import com.github.gotify.NotificationSupport
import com.github.gotify.R
import com.github.gotify.Settings
import com.github.gotify.Utils
import com.github.gotify.api.ApiException
import com.github.gotify.api.Callback
import com.github.gotify.api.ClientFactory
import com.github.gotify.client.api.ApplicationApi
import com.github.gotify.client.api.MessageApi
import com.github.gotify.client.model.Application
import com.github.gotify.client.model.Message
import com.github.gotify.log.LoggerHelper
import com.github.gotify.messages.Extras
import com.github.gotify.messages.ProfileSwitchActivity
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.time.Duration.Companion.seconds
import org.tinylog.kotlin.Logger

/** A single Android foreground service, with independent live stream and REST cursor per server. */
internal class WebSocketService : Service() {
    companion object {
        val NEW_MESSAGE_BROADCAST = BuildConfig.APPLICATION_ID + ".NEW_MESSAGE"
        const val PROFILE_EXTRA = "profile"
        val STATUS_BROADCAST = BuildConfig.APPLICATION_ID + ".STATUS"
    }

    private val sessions = ConcurrentHashMap<String, Session>()
    private val handler = Handler(Looper.getMainLooper())
    @Volatile private var destroyed = false
    private val markwon by lazy { MarkwonFactory.createForNotification(this) }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            sessions.values.forEach { it.reconnect() }
        }
    }

    override fun onCreate() {
        super.onCreate()
        LoggerHelper.init(this)
        NotificationSupport.createForegroundChannel(this, manager())
        val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
        cm.registerDefaultNetworkCallback(networkCallback)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (destroyed) return START_NOT_STICKY
        refreshForeground()
        val configured = Settings.profiles(this).map { Settings(this, it) }.filter { it.tokenExists() }
        // Rebuild sessions on explicit service restart (settings or account changes);
        // persisted reconciliation floors prevent repeated notifications.
        sessions.values.forEach { it.close() }
        sessions.clear()
        if (configured.isEmpty()) {
            stopSelf()
            return START_NOT_STICKY
        }
        configured.forEach { settings ->
            val session = Session(settings)
            sessions[settings.profileId] = session
            session.start()
        }
        refreshForeground()
        return START_STICKY
    }

    override fun onDestroy() {
        destroyed = true
        sessions.values.forEach { it.close() }
        sessions.clear()
        handler.removeCallbacksAndMessages(null)
        val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
        runCatching { cm.unregisterNetworkCallback(networkCallback) }
        super.onDestroy()
    }

    private inner class Session(val settings: Settings) {
        val profileId = settings.profileId
        val appNames = ConcurrentHashMap<Long, Application>()
        private val executor = Executors.newSingleThreadScheduledExecutor()
        private val client = ClientFactory.clientToken(settings)
        private val scanner = CatchUpScanner(this@WebSocketService, profileId, client.createService(MessageApi::class.java))
        @Volatile private var closed = false
        @Volatile var live = false
            private set
        @Volatile private var authFailed = false
        private var connection: WebSocketConnection? = null

        fun valid(): Boolean = !closed && !destroyed && sessions[profileId] === this

        fun start() {
            setStatus(getString(R.string.ext_connecting))
            executor.execute {
                reconcile()
                if (!valid()) return@execute
                val prefs = PreferenceManager.getDefaultSharedPreferences(this@WebSocketService)
                val reconnect = prefs.getString(getString(R.string.setting_key_reconnect_delay), "60")
                    ?.toIntOrNull()?.coerceIn(5, 60) ?: 60
                val backoff = prefs.getBoolean(getString(R.string.setting_key_exponential_backoff), true)
                if (!authFailed) {
                    connection = WebSocketConnection(settings.url, settings.sslSettings(), settings.token,
                        reconnect.seconds, backoff)
                        .onOpen {
                            if (valid()) {
                                live = true
                                setStatus(getString(R.string.ext_live))
                                if (!executor.isShutdown) executor.execute { reconcile() }
                            }
                        }
                        .onClose {
                            live = false
                            if (valid() && !authFailed) {
                                setStatus(getString(R.string.ext_reconnecting))
                                connection?.scheduleReconnectNow(15.seconds)
                            }
                        }
                        .onFailure { status, _ ->
                            live = false
                            if (status == "HTTP 401" || status == "HTTP 403") {
                                authFailed = true
                                setStatus(getString(R.string.ext_sign_in_required))
                            } else if (valid()) setStatus(getString(R.string.ext_reconnecting))
                        }
                        .onMessage { message ->
                            if (valid() && InboxPreferences.accept(this@WebSocketService, profileId, message.id, message.appid))
                                deliver(this, message)
                        }
                        .onReconnected {}
                    connection?.start()
                }
                fetchApps()
            }
            executor.scheduleWithFixedDelay({ reconcile() }, 60, 60, TimeUnit.SECONDS)
        }

        fun reconnect() {
            if (valid() && !authFailed) connection?.start()
        }

        fun close() {
            closed = true
            live = false
            connection?.close()
            executor.shutdownNow()
        }

        private fun setStatus(status: String) {
            if (!valid()) return
            InboxPreferences.connectionStatus(this@WebSocketService, profileId, status)
            sendBroadcast(Intent(STATUS_BROADCAST).setPackage(packageName).putExtra(PROFILE_EXTRA, profileId))
            handler.post { refreshForeground() }
        }

        private fun fetchApps() {
            client.createService(ApplicationApi::class.java).apps.enqueue(
                Callback.call(onSuccess = Callback.SuccessBody { apps ->
                    if (valid()) {
                        appNames.clear()
                        appNames.putAll(apps.associateBy { it.id })
                        NotificationSupport.createChannels(this@WebSocketService, manager(), apps, profileId)
                    }
                }, onError = {}))
        }

        private fun reconcile() {
            if (!valid() || authFailed) return
            try {
                scanner.reconcile { messages ->
                    if (valid()) {
                        if (messages.size > 5) {
                            messages.forEach { broadcast(this, it) }
                            showNotification(this, NotificationSupport.ID.GROUPED.toLong(),
                                getString(R.string.missed_messages), getString(R.string.grouped_message, messages.size),
                                messages.maxOf { it.priority ?: 0L }, null, -1L)
                        } else messages.forEach { deliver(this, it) }
                    }
                }
                if (!live && valid()) setStatus(getString(R.string.ext_periodic_checks))
            } catch (e: ApiException) {
                if (e.code == 401 || e.code == 403) {
                    authFailed = true
                    live = false
                    connection?.close()
                    setStatus(getString(R.string.ext_sign_in_required))
                } else if (!live) setStatus(getString(R.string.ext_offline))
            } catch (_: Exception) {
                if (!live) setStatus(getString(R.string.ext_offline))
                Logger.warn("Message reconciliation will retry")
            }
        }
    }

    private fun manager() = getSystemService(NOTIFICATION_SERVICE) as NotificationManager

    private fun refreshForeground() {
        if (destroyed) return
        val live = sessions.values.count { it.live }
        val total = sessions.size
        val target = profileIntent(Settings.activeProfile(this), 0L)
        val pending = PendingIntent.getActivity(this, 0, target, PendingIntent.FLAG_IMMUTABLE)
        val builder = NotificationCompat.Builder(this, NotificationSupport.Channel.FOREGROUND)
            .setSmallIcon(R.drawable.ic_gotify)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentTitle(if (total == 0) getString(R.string.ext_connecting) else getString(R.string.ext_live_count, live, total))
            .setContentText(getString(R.string.ext_background))
            .setContentIntent(pending)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NotificationSupport.ID.FOREGROUND, builder.build(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else startForeground(NotificationSupport.ID.FOREGROUND, builder.build())
    }

    private fun deliver(session: Session, message: Message) {
        if (!session.valid()) return
        broadcast(session, message)
        showNotification(session, message.id, message.title ?: "", message.message,
            message.priority ?: 0L, message.extras, message.appid)
    }

    private fun broadcast(session: Session, message: Message) {
        if (!session.valid()) return
        val intent = Intent(NEW_MESSAGE_BROADCAST).setPackage(packageName)
            .putExtra(PROFILE_EXTRA, session.profileId)
            .putExtra("message", Utils.JSON.toJson(message))
        sendBroadcast(intent)
    }

    private fun profileIntent(profileId: String, id: Long): Intent =
        Intent(this, ProfileSwitchActivity::class.java)
            .setAction("$packageName.OPEN_PROFILE")
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            .setData("gotifyext-internal://profile/$profileId/$id".toUri())
            .putExtra(PROFILE_EXTRA, profileId)

    private fun showNotification(session: Session, id: Long, title: String, body: String,
                                 priority: Long, extras: Map<String, Any>?, appId: Long) {
        if (!session.valid()) return
        val profileId = session.profileId
        val targetUrl = Extras.getNestedValue(String::class.java, extras, "client::notification", "click", "url")
        val target = if (targetUrl != null && InboxPreferences.safeWebUrl(targetUrl))
            Intent(Intent.ACTION_VIEW, targetUrl.toUri()) else profileIntent(profileId, id)
        val pending = PendingIntent.getActivity(this, (profileId.hashCode() xor id.hashCode()),
            target, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val group = "$profileId:$appId"
        val channel = if (NotificationSupport.areAppChannelsRequested(this)) {
            val channelId = NotificationSupport.getChannelID(priority, group)
            NotificationSupport.createChannelIfNonexistent(this, group, channelId)
            channelId
        } else NotificationSupport.convertPriorityToChannel(priority)
        val server = session.settings.url.toUri().host ?: "Gotify"
        val hidden = InboxPreferences.displayOption(this, "hide_previews")
        val text = if (hidden) getString(R.string.ext_new_notification) else if (Extras.useMarkdown(extras))
            markwon.toMarkdown(body).toString() else body
        val builder = NotificationCompat.Builder(this, channel)
            .setSmallIcon(R.drawable.ic_gotify)
            .setAutoCancel(true)
            .setContentTitle(if (hidden) server else title)
            .setSubText(server)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(pending)
            .setDefaults(Notification.DEFAULT_LIGHTS or Notification.DEFAULT_SOUND)
            .setLights(Color.CYAN, 1000, 5000)
            .setColor(ContextCompat.getColor(this, R.color.colorPrimary))
        // Only same-origin application icons use profile-specific server TLS settings.
        session.appNames[appId]?.let { app ->
            runCatching { builder.setLargeIcon(CoilInstance.getIcon(this, app, profileId)) }
        }
        val image = Extras.getNestedValue(String::class.java, extras, "client::notification", "bigImageUrl")
        if (!hidden && image != null && InboxPreferences.remoteImages(this) && InboxPreferences.safeWebUrl(image)) {
            runCatching { builder.setStyle(NotificationCompat.BigPictureStyle()
                .bigPicture(CoilInstance.getRemoteImageFromUrl(this, image))) }
        }
        // A stable per-server notification tag prevents IDs from different servers replacing another.
        if (session.valid()) manager().notify(profileId, Utils.longToInt(id), builder.build())
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
