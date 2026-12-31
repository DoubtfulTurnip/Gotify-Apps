package com.github.gotify.messages

import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import com.github.gotify.CoilInstance
import com.github.gotify.Settings
import com.github.gotify.init.InitializationActivity
import com.github.gotify.service.WebSocketService

/** Only immutable notification PendingIntents can open this non-exported activity. */
internal class ProfileSwitchActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(WebSocketService.PROFILE_EXTRA)
        val valid = id != null && id in Settings.profiles(this) && Settings(this, id).tokenExists()
        android.util.Log.i("GotifyProfileRoute", "Notification route valid=$valid")
        if (valid && id != null) {
            if (id != Settings.activeProfile(this)) CoilInstance.evict(this)
            Settings.selectProfile(this, id)
            android.util.Log.i("GotifyProfileRoute", "Profile selected")
        }
        // Notification taps can arrive while another profile is visible.
        // Replace the stale task instead of resuming its old profile ViewModel.
        startActivity(Intent(this, InitializationActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
        finish()
    }
}
