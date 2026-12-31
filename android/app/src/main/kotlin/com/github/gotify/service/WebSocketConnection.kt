package com.github.gotify.service

import android.app.AlarmManager
import android.app.AlarmManager.OnAlarmListener
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.github.gotify.SSLSettings
import com.github.gotify.Utils
import com.github.gotify.api.CertUtils
import com.github.gotify.client.model.Message
import java.util.Calendar
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.pow
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.tinylog.kotlin.Logger

internal class WebSocketConnection(
    private val baseUrl: String,
    settings: SSLSettings,
    private val token: String?,
    private val alarmManager: AlarmManager,
    private val reconnectDelay: Duration,
    private val exponentialBackoff: Boolean
) {
    companion object {
        private val ID = AtomicLong(0)
    }

    private var currentId = -1L
    private var alarmManagerCallback: OnAlarmListener? = null
    private var handlerCallback: Runnable? = null
    private val client: OkHttpClient
    private val reconnectHandler = Handler(Looper.getMainLooper())
    private var errorCount = 0

    private var webSocket: WebSocket? = null
    private lateinit var onMessageCallback: (Message) -> Unit
    private lateinit var onClose: Runnable
    private lateinit var onOpen: Runnable
    private lateinit var onFailure: OnNetworkFailureRunnable
    private lateinit var onReconnected: Runnable
    private var state: State? = null

    init {
        val builder = OkHttpClient.Builder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(1, TimeUnit.MINUTES)
            .connectTimeout(10, TimeUnit.SECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
        CertUtils.applySslSettings(builder, settings)
        client = builder.build()
    }

    @Synchronized
    fun onMessage(onMessage: (Message) -> Unit): WebSocketConnection {
        this.onMessageCallback = onMessage
        return this
    }

    @Synchronized
    fun onClose(onClose: Runnable): WebSocketConnection {
        this.onClose = onClose
        return this
    }

    @Synchronized
    fun onOpen(onOpen: Runnable): WebSocketConnection {
        this.onOpen = onOpen
        return this
    }

    @Synchronized
    fun onFailure(onFailure: OnNetworkFailureRunnable): WebSocketConnection {
        this.onFailure = onFailure
        return this
    }

    @Synchronized
    fun onReconnected(onReconnected: Runnable): WebSocketConnection {
        this.onReconnected = onReconnected
        return this
    }

    private fun request(): Request {
        val url = baseUrl.toHttpUrlOrNull()!!
            .newBuilder()
            .addPathSegment("stream")
            .addQueryParameter("token", token)
            .build()
        return Request.Builder().url(url).get().build()
    }

    @Synchronized
    fun start(): WebSocketConnection {
        if (state == State.Connecting || state == State.Connected) {
            return this
        }
        close()
        state = State.Connecting
        val nextId = ID.incrementAndGet()
        currentId = nextId
        Logger.info("WebSocket($nextId): starting...")

        webSocket = client.newWebSocket(request(), Listener(nextId))
        return this
    }

    @Synchronized
    fun close() {
        currentId = -1L
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            alarmManagerCallback?.run(alarmManager::cancel)
            alarmManagerCallback = null
        } else {
            handlerCallback?.run(reconnectHandler::removeCallbacks)
            handlerCallback = null
        }
        state = State.Disconnected
        if (webSocket != null) {
            webSocket?.cancel()
            closed()
            Logger.info("WebSocket(${ID.get()}): closing existing connection.")
        }
    }

    @Synchronized
    private fun closed() {
        webSocket = null
        state = State.Disconnected
    }

    fun scheduleReconnectNow(scheduleIn: Duration) = scheduleReconnect(currentId, scheduleIn)

    @Synchronized
    fun scheduleReconnect(id: Long, scheduleIn: Duration) {
        if (state == State.Connecting || state == State.Connected) {
            return
        }
        state = State.Scheduled

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            Logger.info("WebSocket: scheduling a restart in $scheduleIn (via alarm manager)")
            val future = Calendar.getInstance()
            future.add(Calendar.SECOND, scheduleIn.inWholeSeconds.toInt())

            alarmManagerCallback?.run(alarmManager::cancel)
            val cb = OnAlarmListener { syncExec(id) { start() } }
            alarmManagerCallback = cb
            alarmManager.setExact(
                AlarmManager.RTC_WAKEUP,
                future.timeInMillis,
                "reconnect-tag",
                cb,
                null
            )
        } else {
            Logger.info("WebSocket: scheduling a restart in $scheduleIn")
            handlerCallback?.run(reconnectHandler::removeCallbacks)
            val cb = Runnable { syncExec(id) { start() } }
            handlerCallback = cb
            reconnectHandler.postDelayed(cb, scheduleIn.inWholeMilliseconds)
        }
    }

    private inner class Listener(private val id: Long) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            syncExec(id) {
                state = State.Connected
                Logger.info("WebSocket($id): opened")
                onOpen.run()

                if (errorCount > 0) {
                    onReconnected.run()
                    errorCount = 0
                }
            }
            super.onOpen(webSocket, response)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            syncExec(id) {
                Logger.info("WebSocket($id): received message")
                runCatching { Utils.JSON.fromJson(text, Message::class.java) }
                    .getOrNull()?.let(onMessageCallback)
            }
            super.onMessage(webSocket, text)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            syncExec(id) {
                val wasConnected = state == State.Connected
                closed()
                if (wasConnected) {
                    Logger.warn("WebSocket($id): closed")
                    onClose.run()
                }
            }
            super.onClosed(webSocket, code, reason)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            val code = if (response != null) "StatusCode: ${response.code}" else ""
            Logger.error { "WebSocket($id): failure $code" }
            syncExec(id) {
                closed()

                errorCount++

                var scheduleIn = reconnectDelay
                if (exponentialBackoff) {
                    scheduleIn *= 2.0.pow(errorCount - 1)
                }
                scheduleIn = scheduleIn.coerceIn(5.seconds..1.minutes)

                onFailure.execute(response?.let { "HTTP ${it.code}" } ?: "unreachable", scheduleIn)
                if (response?.code != 401 && response?.code != 403) scheduleReconnect(id, scheduleIn)
            }
            super.onFailure(webSocket, t, response)
        }
    }

    @Synchronized
    private fun syncExec(id: Long, runnable: () -> Unit) {
        if (currentId == id && id >= 0) {
            runnable()
        }
    }

    internal fun interface OnNetworkFailureRunnable {
        fun execute(status: String, reconnectIn: Duration)
    }

    internal enum class State {
        Scheduled,
        Connecting,
        Connected,
        Disconnected
    }
}
