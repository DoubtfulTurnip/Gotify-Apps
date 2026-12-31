package com.github.gotify.messages

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Canvas
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.Bundle
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.widget.ImageButton
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.ActionBarDrawerToggle
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.DrawableCompat
import androidx.core.graphics.drawable.toDrawable
import androidx.core.net.toUri
import androidx.core.view.GravityCompat
import androidx.drawerlayout.widget.DrawerLayout.SimpleDrawerListener
import androidx.lifecycle.ViewModelProvider
import androidx.preference.PreferenceManager
import androidx.recyclerview.widget.DividerItemDecoration
import androidx.recyclerview.widget.ItemTouchHelper
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import coil.request.ImageRequest
import com.github.gotify.BuildConfig
import com.github.gotify.InboxPreferences
import com.github.gotify.CoilInstance
import com.github.gotify.MissedMessageUtil
import com.github.gotify.R
import com.github.gotify.Settings
import com.github.gotify.Utils
import com.github.gotify.Utils.launchCoroutine
import com.github.gotify.api.Api
import com.github.gotify.api.ApiException
import com.github.gotify.api.ClientFactory
import com.github.gotify.client.ApiClient
import com.github.gotify.client.api.AuthApi
import com.github.gotify.client.api.ClientApi
import com.github.gotify.client.api.MessageApi
import com.github.gotify.client.model.Application
import com.github.gotify.client.model.Message
import com.github.gotify.databinding.ActivityMessagesBinding
import com.github.gotify.init.InitializationActivity
import com.github.gotify.log.LogsActivity
import com.github.gotify.login.LoginActivity
import com.github.gotify.messages.provider.MessageState
import com.github.gotify.messages.provider.MessageWithImage
import com.github.gotify.service.WebSocketService
import com.github.gotify.settings.SettingsActivity
import com.github.gotify.sharing.ShareActivity
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.navigation.NavigationView
import com.google.android.material.snackbar.BaseTransientBottomBar.BaseCallback
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.tinylog.kotlin.Logger

internal class MessagesActivity :
    AppCompatActivity(),
    NavigationView.OnNavigationItemSelectedListener {
    private lateinit var binding: ActivityMessagesBinding
    private lateinit var viewModel: MessagesModel
    private var isLoadMore = false
    private var updateAppOnDrawerClose: Long? = null
    private lateinit var listMessageAdapter: ListMessageAdapter
    private lateinit var onBackPressedCallback: OnBackPressedCallback
    private val filterTargets = mutableListOf<coil.target.Target>()
    private var searchQuery = ""
    private var unreadOnly = false
    private var receiverRegistered = false

    private val receiver: BroadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.getStringExtra(WebSocketService.PROFILE_EXTRA) != viewModel.settings.profileId) return
            if (intent.action == WebSocketService.STATUS_BROADCAST) {
                binding.connectionStatus.text = InboxPreferences.connectionStatus(this@MessagesActivity)
                return
            }
            val messageJson = intent.getStringExtra("message") ?: return
            val message = Utils.JSON.fromJson(
                messageJson,
                Message::class.java
            )
            launchCoroutine {
                addSingleMessage(message)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMessagesBinding.inflate(layoutInflater)
        setContentView(binding.root)
        viewModel = ViewModelProvider(this, MessagesModelFactory(this))[MessagesModel::class.java]
        Logger.info("Entering " + javaClass.simpleName)
        initDrawer()

        val layoutManager = LinearLayoutManager(this)
        val messagesView: RecyclerView = binding.messagesView
        val dividerItemDecoration = DividerItemDecoration(
            messagesView.context,
            layoutManager.orientation
        )
        listMessageAdapter = ListMessageAdapter(
            this,
            viewModel.settings,
            CoilInstance.get(this),
            onRead = { refreshAppFilters() },
            appName = { id -> viewModel.appsHolder.get().firstOrNull { it.id == id }?.name }
        ) { message ->
            scheduleDeletion(message)
        }
        addBackPressCallback()

        messagesView.addItemDecoration(dividerItemDecoration)
        messagesView.setHasFixedSize(true)
        messagesView.layoutManager = layoutManager
        messagesView.addOnScrollListener(MessageListOnScrollListener())
        messagesView.adapter = listMessageAdapter
        binding.searchInput.addTextChangedListener(object : android.text.TextWatcher {
            override fun beforeTextChanged(s: CharSequence, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) {
                searchQuery = s.toString()
                updateMessagesAndStopLoading(viewModel.messages[viewModel.appId])
            }
            override fun afterTextChanged(s: android.text.Editable) {}
        })
        binding.unreadOnly.setOnCheckedChangeListener { _, checked ->
            unreadOnly = checked
            updateMessagesAndStopLoading(viewModel.messages[viewModel.appId])
        }

        val appsHolder = viewModel.appsHolder
        appsHolder.onUpdate { onUpdateApps(appsHolder.get()) }
        if (appsHolder.wasRequested()) onUpdateApps(appsHolder.get()) else appsHolder.request()

        val itemTouchHelper = ItemTouchHelper(SwipeToDeleteCallback(listMessageAdapter))
        itemTouchHelper.attachToRecyclerView(messagesView)

        val swipeRefreshLayout = binding.swipeRefresh
        swipeRefreshLayout.setOnRefreshListener { onRefresh() }
        binding.drawerLayout.addDrawerListener(
            object : SimpleDrawerListener() {
                override fun onDrawerOpened(drawerView: View) {
                    onBackPressedCallback.isEnabled = true
                }

                override fun onDrawerClosed(drawerView: View) {
                    updateAppOnDrawerClose?.let { selectApp ->
                        updateAppOnDrawerClose = null
                        viewModel.appId = selectApp
                        launchCoroutine {
                            updateMessagesForApplication(true, selectApp)
                        }
                        invalidateOptionsMenu()
                        refreshAppFilters()
                    }
                    onBackPressedCallback.isEnabled = false
                }
            }
        )

        swipeRefreshLayout.isEnabled = false
        messagesView
            .viewTreeObserver
            .addOnScrollChangedListener {
                val topChild = messagesView.getChildAt(0)
                if (topChild != null) {
                    swipeRefreshLayout.isEnabled = topChild.top == 0
                } else {
                    swipeRefreshLayout.isEnabled = true
                }
            }

        val excludeFromRecent = PreferenceManager.getDefaultSharedPreferences(this)
            .getBoolean(getString(R.string.setting_key_exclude_from_recent), false)
        Utils.setExcludeFromRecent(this, excludeFromRecent)
        launchCoroutine {
            updateMessagesForApplication(true, viewModel.appId)
        }
    }

    override fun onPostCreate(savedInstanceState: Bundle?) {
        super.onPostCreate(savedInstanceState)
        binding.learnGotify.setOnClickListener { openDocumentation() }
    }

    private fun refreshAll() {
        CoilInstance.evict(this)
        startActivity(Intent(this, InitializationActivity::class.java))
        finish()
    }

    private fun onRefresh() {
        CoilInstance.evict(this)
        viewModel.messages.clear()
        launchCoroutine {
            loadMore(viewModel.appId).forEachIndexed { index, message ->
                if (message.image != null) {
                    listMessageAdapter.notifyItemChanged(index)
                }
            }
        }
    }

    private fun openDocumentation() {
        val browserIntent = Intent(Intent.ACTION_VIEW, "https://gotify.net/docs/pushmsg".toUri())
        startActivity(browserIntent)
    }

    private fun onUpdateApps(applications: List<Application>) {
        val menu: Menu = binding.navView.menu
        menu.removeGroup(R.id.apps)
        viewModel.targetReferences.clear()
        updateMessagesAndStopLoading(viewModel.messages[viewModel.appId])
        var selectedItem = menu.findItem(R.id.nav_all_messages)
        menu.findItem(R.id.nav_all_messages).title = getString(R.string.ext_all_count, InboxPreferences.count(this))
        applications.indices.sortedWith(compareByDescending<Int> { InboxPreferences.isPinned(this, applications[it].id) }.thenBy { applications[it].name }).forEach { index ->
            val app = applications[index]
            val item = menu.add(R.id.apps, index, APPLICATION_ORDER, getString(if (InboxPreferences.isPinned(this, app.id)) R.string.ext_pinned_count else R.string.ext_app_count, app.name, InboxPreferences.count(this, app.id)))
            item.isCheckable = true
            if (app.id == viewModel.appId) selectedItem = item
            val t = Utils.toDrawable { icon -> item.icon = icon }
            viewModel.targetReferences.add(t)
            val request = ImageRequest.Builder(this)
                .data(InboxPreferences.safeAppImage(viewModel.settings.url + "/", app.image))
                .error(R.drawable.ic_app_notification)
                .placeholder(R.drawable.ic_placeholder)
                .size(100, 100)
                .target(t)
                .build()
            CoilInstance.get(this).enqueue(request)
        }
        selectAppInMenu(selectedItem)
        refreshAppFilters()
    }

    private fun refreshAppFilters() {
        val container = binding.appFilters
        container.removeAllViews()
        filterTargets.clear()
        val apps = viewModel.appsHolder.get()
        val all = com.google.android.material.chip.Chip(this).apply {
            text = getString(R.string.ext_all_count, InboxPreferences.count(this@MessagesActivity))
            chipIcon = ContextCompat.getDrawable(this@MessagesActivity, R.drawable.ic_dashboard)
            isChipIconVisible = true
            isCheckable = true
            isChecked = viewModel.appId == MessageState.ALL_MESSAGES
            setOnClickListener { selectInboxApp(MessageState.ALL_MESSAGES, "") }
        }
        container.addView(all)
        apps.sortedWith(compareByDescending<Application> { InboxPreferences.isPinned(this, it.id) }
            .thenBy { it.name }).filter {
                it.id == viewModel.appId || InboxPreferences.isPinned(this, it.id) || InboxPreferences.count(this, it.id) > 0
            }.forEach { app ->
                val chip = com.google.android.material.chip.Chip(this).apply {
                    text = getString(if (InboxPreferences.isPinned(this@MessagesActivity, app.id)) R.string.ext_pinned_count else R.string.ext_app_count, app.name, InboxPreferences.count(this@MessagesActivity, app.id))
                    isCheckable = true
                    isChecked = viewModel.appId == app.id
                    chipIcon = ContextCompat.getDrawable(this@MessagesActivity, R.drawable.ic_app_notification)
                    isChipIconVisible = true
                    setOnClickListener { selectInboxApp(app.id, app.name) }
                }
                container.addView(chip)
                val target = Utils.toDrawable { icon -> chip.chipIcon = icon }
                filterTargets.add(target)
                CoilInstance.get(this).enqueue(ImageRequest.Builder(this)
                    .data(InboxPreferences.safeAppImage(viewModel.settings.url + "/", app.image))
                    .size(72, 72).placeholder(R.drawable.ic_placeholder).error(R.drawable.ic_app_notification)
                    .target(target).build())
            }
        binding.connectionStatus.text = InboxPreferences.connectionStatus(this)
        binding.navView.menu.findItem(R.id.nav_all_messages).title =
            getString(R.string.ext_all_count, InboxPreferences.count(this))
        apps.forEachIndexed { index, app ->
            binding.navView.menu.findItem(index)?.takeIf { it.groupId == R.id.apps }?.title =
                getString(if (InboxPreferences.isPinned(this, app.id)) R.string.ext_pinned_count else R.string.ext_app_count, app.name, InboxPreferences.count(this, app.id))
        }
    }

    private fun selectInboxApp(appId: Long, label: String) {
        viewModel.appId = appId
        binding.appBarDrawer.toolbar.subtitle = label
        refreshAppFilters()
        invalidateOptionsMenu()
        launchCoroutine { updateMessagesForApplication(true, appId) }
    }

    private fun initDrawer() {
        setSupportActionBar(binding.appBarDrawer.toolbar)
        binding.navView.itemIconTintList = null
        val toggle = ActionBarDrawerToggle(
            this,
            binding.drawerLayout,
            binding.appBarDrawer.toolbar,
            R.string.navigation_drawer_open,
            R.string.navigation_drawer_close
        )
        binding.drawerLayout.addDrawerListener(toggle)
        toggle.syncState()

        binding.navView.setNavigationItemSelectedListener(this)
        val headerView = binding.navView.getHeaderView(0)

        val settings = viewModel.settings

        val user = headerView.findViewById<TextView>(R.id.header_user)
        user.text = settings.user?.name

        val connection = headerView.findViewById<TextView>(R.id.header_connection)
        connection.text = settings.url

        val version = headerView.findViewById<TextView>(R.id.header_version)
        version.text =
            getString(R.string.versions, BuildConfig.VERSION_NAME, settings.serverVersion)

        val refreshAll = headerView.findViewById<ImageButton>(R.id.refresh_all)
        refreshAll.setOnClickListener { refreshAll() }
    }

    private fun addBackPressCallback() {
        onBackPressedCallback = object : OnBackPressedCallback(false) {
            override fun handleOnBackPressed() {
                if (binding.drawerLayout.isDrawerOpen(GravityCompat.START)) {
                    binding.drawerLayout.closeDrawer(GravityCompat.START)
                }
            }
        }
        onBackPressedDispatcher.addCallback(this, onBackPressedCallback)
    }

    override fun onNavigationItemSelected(item: MenuItem): Boolean {
        // Handle navigation view item clicks here.
        val id = item.itemId
        if (item.groupId == R.id.apps) {
            val app = viewModel.appsHolder.get()[id]
            updateAppOnDrawerClose = app.id
            startLoading()
            binding.appBarDrawer.toolbar.subtitle = item.title
        } else if (id == R.id.nav_all_messages) {
            updateAppOnDrawerClose = MessageState.ALL_MESSAGES
            startLoading()
            binding.appBarDrawer.toolbar.subtitle = ""
        } else if (id == R.id.logout) {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.logout)
                .setMessage(getString(R.string.logout_confirm))
                .setPositiveButton(R.string.yes) { _, _ -> doLogout() }
                .setNegativeButton(R.string.cancel, null)
                .show()
        } else if (id == R.id.nav_logs) {
            startActivity(Intent(this, LogsActivity::class.java))
        } else if (id == R.id.settings) {
            startActivity(Intent(this, SettingsActivity::class.java))
        } else if (id == R.id.push_message) {
            val intent = Intent(this@MessagesActivity, ShareActivity::class.java)
            startActivity(intent)
        }
        binding.drawerLayout.closeDrawer(GravityCompat.START)
        return true
    }

    private fun doLogout() {
        setContentView(R.layout.splash)
        launchCoroutine {
            deleteClientAndNavigateToLogin()
        }
    }

    private fun startLoading() {
        binding.swipeRefresh.isRefreshing = true
        binding.messagesView.visibility = View.GONE
    }

    private fun stopLoading() {
        binding.swipeRefresh.isRefreshing = false
        binding.messagesView.visibility = View.VISIBLE
    }

    override fun onResume() {
        if (Settings.activeProfile(this) != viewModel.settings.profileId) {
            super.onResume()
            finish()
            return
        }
        Logger.info("OnResume " + javaClass.simpleName)
        val context = applicationContext
        val nManager = context.getSystemService(NOTIFICATION_SERVICE) as NotificationManager
        binding.notificationPermissionNote.visibility = if (nManager.areNotificationsEnabled()) View.GONE else View.VISIBLE
        binding.notificationPermissionNote.setOnClickListener {
            startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName))
        }
        nManager.activeNotifications.filter { it.tag == viewModel.settings.profileId }
            .forEach { nManager.cancel(it.tag, it.id) }
        val filter = IntentFilter()
        filter.addAction(WebSocketService.NEW_MESSAGE_BROADCAST)
        filter.addAction(WebSocketService.STATUS_BROADCAST)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(receiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @SuppressLint("UnspecifiedRegisterReceiverFlag")
            ContextCompat.registerReceiver(this, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        }
        receiverRegistered = true
        launchCoroutine {
            updateMissedMessages(viewModel.messages.getLastReceivedMessage())
        }
        var selectedIndex = R.id.nav_all_messages
        onUpdateApps(viewModel.appsHolder.get())
        val appId = viewModel.appId
        if (appId != MessageState.ALL_MESSAGES) {
            val apps = viewModel.appsHolder.get()
            apps.indices.forEach { index ->
                if (apps[index].id == appId) {
                    selectedIndex = index
                }
            }
        }
        // Force re-render of all items to update relative date-times on app resume.
        listMessageAdapter.notifyDataSetChanged()
        val searchEnabled = InboxPreferences.displayOption(this, "show_search")
        binding.searchInput.visibility = if (searchEnabled) View.VISIBLE else View.GONE
        binding.unreadOnly.visibility = if (searchEnabled) View.VISIBLE else View.GONE
        if (!searchEnabled) {
            binding.searchInput.text.clear()
            binding.unreadOnly.isChecked = false
        }
        selectAppInMenu(binding.navView.menu.findItem(selectedIndex))
        super.onResume()
    }

    override fun onPause() {
        if (receiverRegistered) {
            unregisterReceiver(receiver)
            receiverRegistered = false
        }
        super.onPause()
    }

    private fun selectAppInMenu(appItem: MenuItem?) {
        if (appItem != null) {
            appItem.isChecked = true
            if (appItem.itemId != R.id.nav_all_messages) {
                binding.appBarDrawer.toolbar.subtitle = appItem.title
            }
        }
    }

    private fun scheduleDeletion(message: Message) {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.delete_message)
            .setMessage(R.string.ack)
            .setPositiveButton(R.string.yes) { _, _ ->
                val adapter = binding.messagesView.adapter as ListMessageAdapter
                val messages = viewModel.messages
                messages.deleteLocal(message)
                adapter.updateList(messages[viewModel.appId])
                showDeletionSnackbar()
            }
            .setNegativeButton(R.string.cancel) { _, _ -> listMessageAdapter.notifyDataSetChanged() }
            .setOnCancelListener { listMessageAdapter.notifyDataSetChanged() }
            .show()

    }

    private fun undoDelete() {
        val messages = viewModel.messages
        val deletion = messages.undoDeleteLocal()
        if (deletion != null) {
            val adapter = binding.messagesView.adapter as ListMessageAdapter
            val appId = viewModel.appId
            adapter.updateList(messages[appId])
        }
    }

    private fun showDeletionSnackbar() {
        val view: View = binding.swipeRefresh
        val snackbar = Snackbar.make(view, R.string.snackbar_deleted, Snackbar.LENGTH_LONG)
        snackbar.setAction(R.string.snackbar_undo) { undoDelete() }
        snackbar.addCallback(SnackbarCallback())
        snackbar.show()
    }

    private inner class SnackbarCallback : BaseCallback<Snackbar?>() {
        override fun onDismissed(transientBottomBar: Snackbar?, event: Int) {
            super.onDismissed(transientBottomBar, event)
            if (event != DISMISS_EVENT_ACTION && event != DISMISS_EVENT_CONSECUTIVE) {
                // Execute deletion when the snackbar disappeared without pressing the undo button
                // DISMISS_EVENT_CONSECUTIVE should be excluded as well, because it would cause the
                // deletion to be sent to the server twice, since the deletion is sent to the server
                // in MessageFacade if a message is deleted while another message was already
                // waiting for deletion.
                launchCoroutine {
                    commitDeleteMessage()
                }
            }
        }
    }

    private inner class SwipeToDeleteCallback(private val adapter: ListMessageAdapter) :
        ItemTouchHelper.SimpleCallback(0, ItemTouchHelper.LEFT or ItemTouchHelper.RIGHT) {
        private var icon: Drawable?
        private val background: ColorDrawable

        init {
            val backgroundColorId =
                ContextCompat.getColor(this@MessagesActivity, R.color.swipeBackground)
            val iconColorId = ContextCompat.getColor(this@MessagesActivity, R.color.swipeIcon)
            val drawable = ContextCompat.getDrawable(this@MessagesActivity, R.drawable.ic_delete)
            icon = null
            if (drawable != null) {
                icon = DrawableCompat.wrap(drawable.mutate())
                DrawableCompat.setTint(icon!!, iconColorId)
            }
            background = backgroundColorId.toDrawable()
        }

        override fun onMove(
            recyclerView: RecyclerView,
            viewHolder: RecyclerView.ViewHolder,
            target: RecyclerView.ViewHolder
        ) = false

        override fun onSwiped(viewHolder: RecyclerView.ViewHolder, direction: Int) {
            val position = viewHolder.adapterPosition
            val message = adapter.currentList[position]
            scheduleDeletion(message.message)
        }

        override fun onChildDraw(
            c: Canvas,
            recyclerView: RecyclerView,
            viewHolder: RecyclerView.ViewHolder,
            dX: Float,
            dY: Float,
            actionState: Int,
            isCurrentlyActive: Boolean
        ) {
            icon?.let {
                val itemView = viewHolder.itemView
                val iconHeight = itemView.height / 3
                val scale = iconHeight / it.intrinsicHeight.toDouble()
                val iconWidth = (it.intrinsicWidth * scale).toInt()
                val iconMarginLeftRight = 50
                val iconMarginTopBottom = (itemView.height - iconHeight) / 2
                val iconTop = itemView.top + iconMarginTopBottom
                val iconBottom = itemView.bottom - iconMarginTopBottom
                if (dX > 0) {
                    // Swiping to the right
                    val iconLeft = itemView.left + iconMarginLeftRight
                    val iconRight = itemView.left + iconMarginLeftRight + iconWidth
                    it.setBounds(iconLeft, iconTop, iconRight, iconBottom)
                    background.setBounds(
                        itemView.left,
                        itemView.top,
                        itemView.left + dX.toInt(),
                        itemView.bottom
                    )
                } else if (dX < 0) {
                    // Swiping to the left
                    val iconLeft = itemView.right - iconMarginLeftRight - iconWidth
                    val iconRight = itemView.right - iconMarginLeftRight
                    it.setBounds(iconLeft, iconTop, iconRight, iconBottom)
                    background.setBounds(
                        itemView.right + dX.toInt(),
                        itemView.top,
                        itemView.right,
                        itemView.bottom
                    )
                } else {
                    // View is unswiped
                    it.setBounds(0, 0, 0, 0)
                    background.setBounds(0, 0, 0, 0)
                }
                background.draw(c)
                it.draw(c)
            }
            super.onChildDraw(c, recyclerView, viewHolder, dX, dY, actionState, isCurrentlyActive)
        }
    }

    private inner class MessageListOnScrollListener : RecyclerView.OnScrollListener() {
        override fun onScrollStateChanged(view: RecyclerView, scrollState: Int) {}

        override fun onScrolled(view: RecyclerView, dx: Int, dy: Int) {
            val linearLayoutManager = view.layoutManager as LinearLayoutManager?
            if (linearLayoutManager != null) {
                val lastVisibleItem = linearLayoutManager.findLastVisibleItemPosition()
                val totalItemCount = view.adapter!!.itemCount
                if (lastVisibleItem > totalItemCount - 15 &&
                    totalItemCount != 0 &&
                    viewModel.messages.canLoadMore(viewModel.appId)
                ) {
                    if (!isLoadMore) {
                        isLoadMore = true
                        launchCoroutine {
                            loadMore(viewModel.appId)
                        }
                    }
                }
            }
        }
    }

    private suspend fun updateMissedMessages(id: Long) {
        if (id == -1L) return

        val newMessages = MissedMessageUtil(viewModel.client.createService(MessageApi::class.java))
            .missingMessages(id).filterNotNull()
        viewModel.messages.addMessages(newMessages)

        if (newMessages.isNotEmpty()) {
            updateMessagesForApplication(true, viewModel.appId)
        }
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menuInflater.inflate(R.menu.messages_action, menu)
        menu.findItem(R.id.action_mark_app_read).isVisible = viewModel.appId != MessageState.ALL_MESSAGES
        menu.findItem(R.id.action_pin_app).isVisible = viewModel.appId != MessageState.ALL_MESSAGES
        menu.findItem(R.id.action_pin_app).title = getString(if (InboxPreferences.isPinned(this, viewModel.appId)) R.string.ext_unpin_app else R.string.ext_pin_app)
        menu.findItem(R.id.action_delete_app).isVisible =
            viewModel.appId != MessageState.ALL_MESSAGES
        return super.onCreateOptionsMenu(menu)
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            R.id.action_mark_all_read, R.id.action_mark_app_read -> {
                InboxPreferences.markRead(this, if (item.itemId == R.id.action_mark_all_read)
                    MessageState.ALL_MESSAGES else viewModel.appId)
                onUpdateApps(viewModel.appsHolder.get())
                listMessageAdapter.notifyDataSetChanged()
                return true
            }
            R.id.action_pin_app -> {
                InboxPreferences.togglePin(this, viewModel.appId)
                onUpdateApps(viewModel.appsHolder.get())
                invalidateOptionsMenu()
                return true
            }
            R.id.action_servers -> {
                showServers()
                return true
            }
            R.id.action_sort -> {
                val values = arrayOf("newest", "oldest", "priority", "unread")
                MaterialAlertDialogBuilder(this)
                    .setTitle(R.string.ext_sort_loaded)
                    .setSingleChoiceItems(arrayOf(getString(R.string.ext_sort_newest), getString(R.string.ext_sort_oldest), getString(R.string.ext_sort_priority), getString(R.string.ext_sort_unread)),
                        values.indexOf(InboxPreferences.sort(this))) { dialog, index ->
                        InboxPreferences.sort(this, values[index])
                        updateMessagesAndStopLoading(viewModel.messages[viewModel.appId])
                        dialog.dismiss()
                    }.setNegativeButton(R.string.cancel, null).show()
                return true
            }
        }
        if (item.itemId == R.id.action_delete_all) {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.delete_all)
                .setMessage(R.string.ack)
                .setPositiveButton(R.string.yes) { _, _ ->
                    launchCoroutine {
                        deleteMessages(viewModel.appId)
                    }
                }
                .setNegativeButton(R.string.no, null)
                .show()
        }
        if (item.itemId == R.id.action_delete_app) {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.delete_app)
                .setMessage(R.string.delete_app_not_supported)
                .setPositiveButton(android.R.string.ok, null)
                .show()
        }
        return super.onContextItemSelected(item)
    }

    private fun showServers() {
        val ids = Settings.profiles(this)
        val labels = ids.map { id -> getString(R.string.ext_server_count, Settings(this, id).url.ifBlank { getString(R.string.ext_unconfigured_server) }, InboxPreferences.count(this, profileId = id)) } + getString(R.string.ext_add_server)
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.ext_servers)
            .setItems(labels.toTypedArray()) { _, index ->
                val id = if (index == ids.size) Settings.addProfile(this) else ids[index]
                if (id != viewModel.settings.profileId) {
                    CoilInstance.evict(this)
                    Settings.selectProfile(this, id)
                    startActivity(Intent(this, InitializationActivity::class.java))
                    finish()
                }
            }
            .setNegativeButton(R.string.cancel, null).show()
    }

    private suspend fun loadMore(appId: Long): List<MessageWithImage> {
        val messagesWithImages = viewModel.messages.loadMore(appId)
        withContext(Dispatchers.Main) {
            if (viewModel.appId == appId) updateMessagesAndStopLoading(messagesWithImages)
        }
        return messagesWithImages
    }

    private suspend fun updateMessagesForApplication(withLoadingSpinner: Boolean, appId: Long) {
        if (withLoadingSpinner) {
            withContext(Dispatchers.Main) {
                startLoading()
            }
        }
        viewModel.messages.loadMoreIfNotPresent(appId)
        withContext(Dispatchers.Main) {
            if (viewModel.appId == appId) updateMessagesAndStopLoading(viewModel.messages[appId])
        }
    }

    private suspend fun addSingleMessage(message: Message) {
        viewModel.messages.addMessages(listOf(message))
        withContext(Dispatchers.Main) { onUpdateApps(viewModel.appsHolder.get()) }
        updateMessagesForApplication(false, viewModel.appId)
    }

    private suspend fun commitDeleteMessage() {
        viewModel.messages.commitDelete()
        updateMessagesForApplication(false, viewModel.appId)
    }

    private suspend fun deleteMessages(appId: Long) {
        withContext(Dispatchers.Main) {
            startLoading()
        }
        val success = viewModel.messages.deleteAll(appId)
        if (success) {
            InboxPreferences.markRead(this, appId)
            updateMessagesForApplication(false, viewModel.appId)
        } else {
            withContext(Dispatchers.Main) {
                Utils.showSnackBar(this@MessagesActivity, "Delete failed :(")
            }
        }
    }

    private fun deleteClientAndNavigateToLogin() {
        val settings = viewModel.settings
        val tokenClient = ClientFactory.clientToken(settings)
        stopService(Intent(this@MessagesActivity, WebSocketService::class.java))
        try {
            if (settings.importedToken) {
                Logger.info("Removing imported token locally")
            } else {
            Logger.info("Logging out...")
            val authApi = tokenClient.createService(AuthApi::class.java)
            Api.execute(authApi.logout())
            }
        } catch (e: ApiException) {
            if (e.code == 404) {
                Logger.info("Logout endpoint not available, falling back to client deletion")
                deleteCurrentClient(tokenClient, settings)
            } else {
                Logger.error(e, "Could not logout")
            }
        }

        InboxPreferences.clear(this)
        viewModel.settings.clear()
        if (Settings.profiles(this).any { Settings(this, it).tokenExists() }) {
            ContextCompat.startForegroundService(this, Intent(this, WebSocketService::class.java))
        }
        startActivity(Intent(this@MessagesActivity, LoginActivity::class.java))
        finish()
    }

    private fun deleteCurrentClient(tokenClient: ApiClient, settings: Settings) {
        val api = tokenClient.createService(ClientApi::class.java)
        try {
            val clients = Api.execute(api.clients)
            val currentClient = clients.firstOrNull { it.token == settings.token }
            if (currentClient != null) {
                Logger.info("Delete client with id " + currentClient.id)
                Api.execute(api.deleteClient(currentClient.id))
            } else {
                Logger.error("Could not delete client, client does not exist.")
            }
        } catch (e: ApiException) {
            Logger.error(e, "Could not delete client")
        }
    }

    private fun updateMessagesAndStopLoading(messageWithImages: List<MessageWithImage>) {
        isLoadMore = false
        stopLoading()
        val filtered = messageWithImages.filter {
            (!unreadOnly || InboxPreferences.isUnread(this, it.message.id, it.message.appid)) &&
                (searchQuery.isBlank() || it.message.title.orEmpty().contains(searchQuery, true) ||
                    it.message.message.contains(searchQuery, true))
        }
        binding.flipper.displayedChild = if (filtered.isEmpty() && searchQuery.isBlank() && !unreadOnly) 1 else 0
        val adapter = binding.messagesView.adapter as ListMessageAdapter
        val sorted = when (InboxPreferences.sort(this)) {
            "oldest" -> filtered.sortedBy { it.message.id }
            "priority" -> filtered.sortedWith(compareByDescending<MessageWithImage> { it.message.priority ?: 0L }.thenByDescending { it.message.id })
            "unread" -> filtered.sortedWith(compareByDescending<MessageWithImage> { InboxPreferences.isUnread(this, it.message.id, it.message.appid) }.thenByDescending { it.message.id })
            else -> filtered.sortedByDescending { it.message.id }
        }
        val grouped = if (InboxPreferences.displayOption(this, "group_by_app")) sorted.groupBy { it.message.appid }.values.flatten() else sorted
        adapter.updateList(grouped)
        refreshAppFilters()
    }

    private fun ListMessageAdapter.updateList(list: List<MessageWithImage>) {
        this.submitList(if (this.currentList == list) list.toList() else list) {
            if (InboxPreferences.displayOption(this@MessagesActivity, "group_by_app")) notifyDataSetChanged()
            val topChild = binding.messagesView.getChildAt(0)
            if (topChild != null && topChild.top == 0) {
                binding.messagesView.scrollToPosition(0)
            }
        }
    }

    companion object {
        private const val APPLICATION_ORDER = 1
    }
}
