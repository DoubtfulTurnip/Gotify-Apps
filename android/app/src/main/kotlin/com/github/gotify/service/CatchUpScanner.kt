package com.github.gotify.service

import android.content.Context
import com.github.gotify.InboxPreferences
import com.github.gotify.api.Api
import com.github.gotify.client.api.MessageApi
import com.github.gotify.client.model.Message

/**
 * A durable REST scan advances its floor only after traversing every page back
 * to the previous floor. A live event never advances the REST floor.
 * At most ten pages per pass; resume from the stored cursor after interruption.
 */
internal class CatchUpScanner(
    private val context: Context,
    private val profileId: String,
    private val api: MessageApi
) {
    @Synchronized
    fun reconcile(deliver: (List<Message>) -> Unit) {
        var state = InboxPreferences.scan(context, profileId)
        if (state.floor < 0) {
            val page = Api.execute(api.getMessages(1, 0L))
            InboxPreferences.establishBaseline(context, profileId, page.messages.maxOfOrNull { it.id } ?: 0L)
            return
        }
        repeat(10) {
            val page = Api.execute(api.getMessages(100, state.since))
            val messages = page.messages
            val ceiling = state.ceiling ?: maxOf(state.floor, messages.maxOfOrNull { it.id } ?: state.floor)
            val fresh = messages.sortedBy { it.id }.filter {
                it.id <= ceiling && InboxPreferences.accept(context, profileId, it.id, it.appid)
            }
            if (fresh.isNotEmpty()) deliver(fresh)
            val finished = messages.isEmpty() || page.paging.next == null || messages.any { it.id <= state.floor }
            if (finished) {
                InboxPreferences.updateScan(context, profileId, null, ceiling)
                return
            }
            val next = page.paging.since ?: return
            if (next <= 0L || (state.since != null && next >= state.since!!)) return
            InboxPreferences.updateScan(context, profileId, next, ceiling)
            state = InboxPreferences.scan(context, profileId)
        }
    }
}
