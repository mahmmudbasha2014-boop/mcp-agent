package com.mahmoud.madarmedia

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/**
 * Stores the server URL and bearer token.
 * Uses EncryptedSharedPreferences when the device supports it, and falls back
 * to private (non-encrypted) preferences instead of crashing when it does not.
 */
class SettingsStore(context: Context) {

    private val prefs: SharedPreferences = try {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "mcp_agent_secure",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    } catch (t: Throwable) {
        Log.w(TAG, "Encrypted storage unavailable, falling back to private prefs", t)
        context.getSharedPreferences("mcp_agent_plain", Context.MODE_PRIVATE)
    }

    /**
     * Stored values win when present; otherwise the build defaults apply, so a
     * pre-configured build opens straight on the chat screen.
     */
    fun load(): BridgeSettings {
        val defaults = BridgeSettings()
        val storedBaseUrl = prefs.getString(KEY_BASE_URL, "").orEmpty().trim()
        val storedToken = prefs.getString(KEY_TOKEN, "").orEmpty().trim()
        return BridgeSettings(
            baseUrl = storedBaseUrl.ifBlank { defaults.baseUrl },
            bearerToken = storedToken.ifBlank { defaults.bearerToken }
        )
    }

    fun save(baseUrl: String, bearerToken: String) {
        prefs.edit()
            .putString(KEY_BASE_URL, baseUrl.trim())
            .putString(KEY_TOKEN, bearerToken.trim())
            .apply()
    }

    fun loadAvatar(): String = prefs.getString(KEY_AVATAR, "").orEmpty().ifBlank { MadarAvatars[0].id }

    fun saveAvatar(id: String) {
        prefs.edit().putString(KEY_AVATAR, id).apply()
    }

    companion object {
        private const val TAG = "SettingsStore"
        private const val KEY_BASE_URL = "base_url"
        private const val KEY_TOKEN = "bearer_token"
        private const val KEY_AVATAR = "avatar_id"
    }
}
