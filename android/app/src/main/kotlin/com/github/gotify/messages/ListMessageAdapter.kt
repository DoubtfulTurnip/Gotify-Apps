package com.github.gotify.messages

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.SharedPreferences
import android.os.PersistableBundle
import android.text.format.DateUtils
import android.text.util.Linkify
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.preference.PreferenceManager
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import androidx.viewbinding.ViewBinding
import coil.ImageLoader
import coil.load
import com.github.gotify.MarkwonFactory
import com.github.gotify.InboxPreferences
import com.github.gotify.CoilInstance
import android.graphics.Typeface
import android.text.SpannableString
import android.text.style.URLSpan
import android.text.method.LinkMovementMethod
import com.github.gotify.R
import com.github.gotify.Settings
import com.github.gotify.Utils
import com.github.gotify.client.model.Message
import com.github.gotify.databinding.MessageItemBinding
import com.github.gotify.databinding.MessageItemCompactBinding
import com.github.gotify.messages.provider.MessageWithImage
import io.noties.markwon.Markwon
import java.text.DateFormat
import java.time.OffsetDateTime
import java.util.Date

internal class ListMessageAdapter(
    private val context: Context,
    private val settings: Settings,
    private val imageLoader: ImageLoader,
    private val onRead: () -> Unit,
    private val appName: (Long) -> String?,
    private val delete: Delete
) : ListAdapter<MessageWithImage, ListMessageAdapter.ViewHolder>(DiffCallback) {
    private val prefs: SharedPreferences = PreferenceManager.getDefaultSharedPreferences(context)
    private val markwon: Markwon = MarkwonFactory.createForMessage(context, CoilInstance.remote(context), false)
    private val markwonWithImages: Markwon = MarkwonFactory.createForMessage(context, CoilInstance.remote(context), true)
    private val expanded = mutableSetOf<Long>()
    private val explicitImages = mutableSetOf<Long>()

    private val timeFormatRelative =
        context.resources.getString(R.string.time_format_value_relative)
    private val timeFormatPrefsKey = context.resources.getString(R.string.setting_key_time_format)

    private var messageLayout = 0

    init {
        val messageLayoutPrefsKey = context.resources.getString(R.string.setting_key_message_layout)
        val messageLayoutNormal = context.resources.getString(R.string.message_layout_value_normal)
        val messageLayoutSetting = prefs.getString(messageLayoutPrefsKey, messageLayoutNormal)

        messageLayout = if (messageLayoutSetting == messageLayoutNormal) {
            R.layout.message_item
        } else {
            R.layout.message_item_compact
        }
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): ViewHolder {
        val layoutInflater = LayoutInflater.from(parent.context)
        return if (messageLayout == R.layout.message_item) {
            val binding = MessageItemBinding.inflate(layoutInflater, parent, false)
            ViewHolder(binding)
        } else {
            val binding = MessageItemCompactBinding.inflate(layoutInflater, parent, false)
            ViewHolder(binding)
        }
    }

    override fun onBindViewHolder(holder: ViewHolder, position: Int) {
        val message = currentList[position]
        val id = message.message.id
        val appId = message.message.appid
        val grouped = InboxPreferences.displayOption(context, "group_by_app")
        val startsGroup = grouped && (position == 0 || currentList[position - 1].message.appid != appId)
        holder.groupHeading.visibility = if (startsGroup) View.VISIBLE else View.GONE
        if (startsGroup) holder.groupHeading.text = appName(appId) ?: context.getString(R.string.ext_application_id, appId)
        val isExpanded = id in expanded
        val showImages = isExpanded && (InboxPreferences.remoteImages(context) || id in explicitImages)
        holder.message.maxLines = if (isExpanded) Int.MAX_VALUE else 2
        holder.message.visibility = if (!isExpanded && InboxPreferences.displayOption(context, "hide_previews")) View.GONE else View.VISIBLE
        holder.message.autoLinkMask = 0
        if (Extras.useMarkdown(message.message)) {
            (if (showImages) markwonWithImages else markwon).setMarkdown(holder.message, message.message.message)
        } else {
            val text = SpannableString(message.message.message)
            Linkify.addLinks(text, Linkify.WEB_URLS)
            text.getSpans(0, text.length, URLSpan::class.java).filterNot { InboxPreferences.safeWebUrl(it.url) }
                .forEach { text.removeSpan(it) }
            holder.message.text = text
            holder.message.movementMethod = LinkMovementMethod.getInstance()
        }
        holder.title.text = if (InboxPreferences.displayOption(context, "priority_emphasis") &&
            (message.message.priority ?: 0L) >= 8L) context.getString(R.string.ext_high_priority, message.message.title) else message.message.title
        holder.title.setTypeface(null, if (InboxPreferences.isUnread(context, id, appId)) Typeface.BOLD else Typeface.NORMAL)
        holder.title.setOnClickListener {
            if (!expanded.add(id)) expanded.remove(id)
            InboxPreferences.markOne(context, id, appId)
            onRead()
            val pos = holder.adapterPosition
            if (pos != RecyclerView.NO_POSITION) notifyItemChanged(pos)
        }
        holder.loadImages.visibility = if (isExpanded && !showImages && Extras.useMarkdown(message.message) && message.message.message.contains("![")) View.VISIBLE else View.GONE
        holder.loadImages.setOnClickListener {
            explicitImages.add(id)
            val pos = holder.adapterPosition
            if (pos != RecyclerView.NO_POSITION) notifyItemChanged(pos)
        }
        val imageUrl = InboxPreferences.safeAppImage("${settings.url}/", message.image)
        holder.image.load(imageUrl, imageLoader) {
            error(R.drawable.ic_app_notification)
            fallback(R.drawable.ic_app_notification)
            placeholder(R.drawable.ic_app_notification)
        }

        val prefs = PreferenceManager.getDefaultSharedPreferences(context)
        val timeFormat = prefs.getString(timeFormatPrefsKey, timeFormatRelative)
        holder.setDateTime(message.message.date, timeFormat == timeFormatRelative)
        holder.date.setOnClickListener { holder.switchTimeFormat() }

        holder.copy.visibility = if (isExpanded && InboxPreferences.displayOption(context, "quick_actions")) View.VISIBLE else View.GONE
        holder.copy.setOnClickListener { holder.copyMessage() }
        holder.delete.setOnClickListener {
            delete.delete(message.message)
        }
    }

    override fun getItemId(position: Int): Long {
        val currentItem = currentList[position]
        return currentItem.message.id
    }

    // Fix for message not being selectable (https://issuetracker.google.com/issues/37095917)
    override fun onViewAttachedToWindow(holder: ViewHolder) {
        super.onViewAttachedToWindow(holder)
        holder.message.isEnabled = false
        holder.message.isEnabled = true
    }

    class ViewHolder(binding: ViewBinding) : RecyclerView.ViewHolder(binding.root) {
        lateinit var image: ImageView
        lateinit var message: TextView
        lateinit var title: TextView
        lateinit var date: TextView
        lateinit var delete: ImageButton
        lateinit var loadImages: TextView
        lateinit var copy: TextView
        lateinit var groupHeading: TextView

        private var relativeTimeFormat = true
        private lateinit var dateTime: OffsetDateTime

        init {
            enableCopyToClipboard()
            if (binding is MessageItemBinding) {
                image = binding.messageImage
                message = binding.messageText
                title = binding.messageTitle
                date = binding.messageDate
                delete = binding.messageDelete
                loadImages = binding.loadImages
                copy = binding.messageCopy
                groupHeading = binding.groupHeading
            } else if (binding is MessageItemCompactBinding) {
                image = binding.messageImage
                message = binding.messageText
                title = binding.messageTitle
                date = binding.messageDate
                delete = binding.messageDelete
                loadImages = binding.loadImages
                copy = binding.messageCopy
                groupHeading = binding.groupHeading
            }
        }

        fun switchTimeFormat() {
            relativeTimeFormat = !relativeTimeFormat
            updateDate()
        }

        fun setDateTime(dateTime: OffsetDateTime, relativeTimeFormatPreference: Boolean) {
            this.dateTime = dateTime
            relativeTimeFormat = relativeTimeFormatPreference
            updateDate()
        }

        private fun updateDate() {
            val text = if (relativeTimeFormat) {
                // Relative time format
                Utils.dateToRelative(dateTime)
            } else {
                // Absolute time format
                val time = dateTime.toInstant().toEpochMilli()
                val date = Date(time)
                if (DateUtils.isToday(time)) {
                    DateFormat.getTimeInstance(DateFormat.SHORT).format(date)
                } else {
                    DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(date)
                }
            }

            date.text = text
        }

        fun copyMessage() {
            val context = itemView.context
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager?
            val clip = ClipData.newPlainText("GotifyMessageContent", message.text.toString())
            clip.description.extras = PersistableBundle().apply {
                putBoolean("android.content.extra.IS_SENSITIVE", true)
            }
            clipboard?.setPrimaryClip(clip)
            if (clipboard != null) Toast.makeText(context, context.getString(R.string.message_copied_to_clipboard), Toast.LENGTH_SHORT).show()
        }

        private fun enableCopyToClipboard() {
            itemView.setOnLongClickListener {
                copyMessage()
                true
            }
        }
    }

    object DiffCallback : DiffUtil.ItemCallback<MessageWithImage>() {
        override fun areItemsTheSame(
            oldItem: MessageWithImage,
            newItem: MessageWithImage
        ): Boolean {
            return oldItem.message.id == newItem.message.id
        }

        override fun areContentsTheSame(
            oldItem: MessageWithImage,
            newItem: MessageWithImage
        ): Boolean {
            return oldItem == newItem
        }
    }

    fun interface Delete {
        fun delete(message: Message)
    }
}
