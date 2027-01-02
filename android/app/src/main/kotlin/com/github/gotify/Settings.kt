package com.github.gotify

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import com.github.gotify.client.model.User
import java.util.UUID

internal class Settings(context: Context, val profileId: String = activeProfile(context)) {
    private val sharedPreferences: SharedPreferences
    val filesDir: String
    var url: String
        get() = sharedPreferences.getString("url", "")!!
        set(value) = sharedPreferences.edit { putString("url", value) }
    var token: String?
        get() = SecureToken.decrypt(sharedPreferences.getString("encryptedToken", null), "$profileId:token")
        set(value) = sharedPreferences.edit {
            remove("token")
            putString("encryptedToken", value?.let { SecureToken.encrypt(it, "$profileId:token") })
        }
    var importedToken: Boolean
        get() = sharedPreferences.getBoolean("importedToken", false)
        set(value) = sharedPreferences.edit { putBoolean("importedToken", value) }
    var user: User? = null
        get() {
            val username = sharedPreferences.getString("username", null)
            val admin = sharedPreferences.getBoolean("admin", false)
            return if (username != null) {
                User().name(username).admin(admin)
            } else {
                User().name("UNKNOWN").admin(false)
            }
        }
        private set
    var serverVersion: String
        get() = sharedPreferences.getString("version", "UNKNOWN")!!
        set(value) = sharedPreferences.edit { putString("version", value) }
    var legacyCert: String?
        get() = sharedPreferences.getString("cert", null)
        set(value) = sharedPreferences.edit(commit = true) { putString("cert", value) }.toUnit()
    var caCertPath: String?
        get() = sharedPreferences.getString("caCertPath", null)
        set(value) = sharedPreferences
            .edit(commit = true) { putString("caCertPath", value) }
            .toUnit()
    var validateSSL: Boolean
        get() = sharedPreferences.getBoolean("validateSSL", true)
        set(value) = sharedPreferences.edit { putBoolean("validateSSL", value) }
    var clientCertPath: String?
        get() = sharedPreferences.getString("clientCertPath", null)
        set(value) = sharedPreferences.edit { putString("clientCertPath", value) }
    var clientCertPassword: String?
        get() = SecureToken.decrypt(sharedPreferences.getString("clientCertPassEncrypted", null), "$profileId:cert")
        set(value) = sharedPreferences.edit { putString("clientCertPassEncrypted", value?.let { SecureToken.encrypt(it, "$profileId:cert") }) }
    var oidcCodeVerifier: String?
        get() = sharedPreferences.getString("oidc_code_verifier", null)
        set(value) = sharedPreferences.edit { putString("oidc_code_verifier", value) }
    var oidcState: String?
        get() = sharedPreferences.getString("oidc_state", null)
        set(value) = sharedPreferences.edit { putString("oidc_state", value) }

    init {
        require(profileId == "primary" || runCatching { UUID.fromString(profileId).toString() == profileId }.getOrDefault(false))
        sharedPreferences = context.getSharedPreferences("gotify-$profileId", Context.MODE_PRIVATE)
        filesDir = context.filesDir.resolve("profile-$profileId").apply { mkdirs() }.absolutePath
    }

    fun tokenExists(): Boolean = !token.isNullOrEmpty()

    fun clear() {
        sharedPreferences.edit { clear() }
    }

    companion object {
        private fun registry(context: Context) =
            context.getSharedPreferences("gotify-profiles", Context.MODE_PRIVATE)

        @Synchronized
        fun activeProfile(context: Context): String =
            registry(context).getString("active", "primary")!!

        @Synchronized
        fun profiles(context: Context): List<String> =
            registry(context).getStringSet("profiles", setOf("primary"))!!.sorted()

        @Synchronized
        fun addProfile(context: Context): String {
            val id = UUID.randomUUID().toString()
            val prefs = registry(context)
            prefs.edit { putStringSet("profiles", profiles(context).toSet() + id) }
            return id
        }

        @Synchronized
        fun selectProfile(context: Context, id: String) {
            require(id in profiles(context))
            registry(context).edit { putString("active", id) }
        }
    }

    fun setUser(name: String?, admin: Boolean) {
        sharedPreferences.edit { putString("username", name).putBoolean("admin", admin) }
    }

    fun sslSettings(): SSLSettings {
        return SSLSettings(
            validateSSL,
            caCertPath,
            clientCertPath,
            clientCertPassword
        )
    }

    @Suppress("UnusedReceiverParameter")
    private fun Any?.toUnit() = Unit
}
