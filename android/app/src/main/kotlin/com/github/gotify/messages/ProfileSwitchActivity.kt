package com.github.gotify.messages

import android.content.Intent
import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import com.github.gotify.Settings
import com.github.gotify.init.InitializationActivity
import com.github.gotify.service.WebSocketService

/** Only immutable notification PendingIntents can open this non-exported activity. */
internal class ProfileSwitchActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(WebSocketService.PROFILE_EXTRA)
        val target = if (id != null && id in Settings.profiles(this) && Settings(this, id).tokenExists()) {
            Settings.selectProfile(this, id)
            InitializationActivity::class.java
        } else InitializationActivity::class.java
        startActivity(Intent(this, target).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
        finish()
    }
}
