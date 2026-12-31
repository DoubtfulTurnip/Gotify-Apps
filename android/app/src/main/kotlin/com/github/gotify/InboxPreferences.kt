package com.github.gotify

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import androidx.preference.PreferenceManager
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** IDs only. Local to this installation and cleared on logout. */
internal object InboxPreferences {
    private fun prefs(context: Context, profileId: String = Settings.activeProfile(context)): SharedPreferences =
        context.getSharedPreferences("inbox-$profileId", Context.MODE_PRIVATE)

    fun displayOption(context: Context, key: String): Boolean =
        PreferenceManager.getDefaultSharedPreferences(context).getBoolean(key, false)

    fun safeAppImage(base: String, image: String?): String? {
        if (image.isNullOrBlank()) return null
        val origin = base.toHttpUrlOrNull() ?: return null
        val url = origin.resolve(image) ?: return null
        return if (url.scheme == origin.scheme && url.host == origin.host &&
            url.port == origin.port && url.username.isEmpty() && url.password.isEmpty()) url.toString() else null
    }

    fun remoteImages(context: Context): Boolean =
        PreferenceManager.getDefaultSharedPreferences(context)
            .getBoolean("remote_images", false)

    fun safeWebUrl(url: String): Boolean {
        val parsed = url.toHttpUrlOrNull() ?: return false
        return parsed.username.isEmpty() && parsed.password.isEmpty()
    }

    data class Scan(val floor: Long, val since: Long?, val ceiling: Long?)

    @Synchronized
    fun scan(context: Context, profileId: String): Scan {
        val prefs = prefs(context, profileId)
        return Scan(prefs.getLong("floor", -1L),
            prefs.getLong("since", -1L).takeIf { it >= 0 },
            prefs.getLong("ceiling", -1L).takeIf { it >= 0 })
    }

    @Synchronized
    fun accept(context: Context, profileId: String, id: Long, appId: Long): Boolean {
        val prefs = prefs(context, profileId)
        val floor = prefs.getLong("floor", -1L)
        val observed = prefs.getStringSet("observed", emptySet())!!
        if (!DeliveryIndex.newId(floor, observed, id)) return false
        prefs.edit(commit = true) {
            putStringSet("observed", DeliveryIndex.observe(observed, id))
            putStringSet("unread", InboxIndex.add(prefs.getStringSet("unread", emptySet())!!, id, appId))
        }
        return true
    }

    @Synchronized
    fun updateScan(context: Context, profileId: String, since: Long?, ceiling: Long) {
        val prefs = prefs(context, profileId)
        prefs.edit(commit = true) {
            if (since == null) {
                val floor = maxOf(prefs.getLong("floor", -1), ceiling)
                putLong("floor", floor)
                putStringSet("observed", DeliveryIndex.compact(
                    prefs.getStringSet("observed", emptySet())!!, floor))
                remove("since")
                remove("ceiling")
            } else {
                putLong("since", since)
                putLong("ceiling", ceiling)
            }
        }
    }

    @Synchronized
    fun establishBaseline(context: Context, profileId: String, id: Long) {
        if (scan(context, profileId).floor < 0) updateScan(context, profileId, null, id)
    }

    @Synchronized
    fun count(context: Context, appId: Long = -1L, profileId: String = Settings.activeProfile(context)): Int =
        InboxIndex.count(prefs(context, profileId).getStringSet("unread", emptySet())!!, appId)

    @Synchronized
    fun isUnread(context: Context, id: Long, appId: Long): Boolean =
        "$id:$appId" in prefs(context).getStringSet("unread", emptySet())!!

    @Synchronized
    fun markRead(context: Context, appId: Long = -1L) {
        val prefs = prefs(context)
        val old = prefs.getStringSet("unread", emptySet())!!
        prefs.edit {
            putStringSet("unread", InboxIndex.markRead(old, appId))
        }
    }

    @Synchronized
    fun markOne(context: Context, id: Long, appId: Long) {
        val prefs = prefs(context)
        val old = prefs.getStringSet("unread", emptySet())!!
        prefs.edit { putStringSet("unread", InboxIndex.markOne(old, id, appId)) }
    }

    @Synchronized
    fun isPinned(context: Context, id: Long): Boolean =
        "$id" in prefs(context).getStringSet("pins", emptySet())!!

    @Synchronized
    fun togglePin(context: Context, id: Long) {
        val prefs = prefs(context)
        val old = prefs.getStringSet("pins", emptySet())!!.toMutableSet()
        if (!old.add("$id")) old.remove("$id")
        prefs.edit { putStringSet("pins", old) }
    }

    fun connectionStatus(context: Context, profileId: String, value: String) =
        prefs(context, profileId).edit { putString("connectionStatus", value) }

    fun connectionStatus(context: Context): String =
        prefs(context).getString("connectionStatus", context.getString(R.string.ext_connecting))!!

    fun sort(context: Context): String = prefs(context).getString("sort", "newest")!!

    fun sort(context: Context, value: String) {
        require(value in listOf("newest", "oldest", "priority", "unread"))
        prefs(context).edit { putString("sort", value) }
    }

    @Synchronized
    fun clear(context: Context, profileId: String = Settings.activeProfile(context)) {
        prefs(context, profileId).edit { clear() }
    }
}
