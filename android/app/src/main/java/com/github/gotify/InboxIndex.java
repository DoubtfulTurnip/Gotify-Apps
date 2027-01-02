package com.github.gotify;

import java.util.HashSet;
import java.util.Set;

/** Pure, immutable local unread-index operations, no message content or credentials. */
public final class InboxIndex {
    private InboxIndex() {}

    public static Set<String> add(Set<String> unread, long id, long appId) {
        Set<String> result = new HashSet<>(unread);
        result.add(id + ":" + appId);
        return result;
    }

    public static int count(Set<String> unread, long appId) {
        int count = 0;
        for (String entry : unread) if (matches(entry, appId)) count++;
        return count;
    }

    public static Set<String> markRead(Set<String> unread, long appId) {
        Set<String> result = new HashSet<>(unread);
        result.removeIf(entry -> matches(entry, appId));
        return result;
    }

    public static Set<String> markOne(Set<String> unread, long id, long appId) {
        Set<String> result = new HashSet<>(unread);
        result.remove(id + ":" + appId);
        return result;
    }

    private static boolean matches(String entry, long appId) {
        return appId == -1 || entry.endsWith(":" + appId);
    }
}
