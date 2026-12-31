package com.github.gotify;

import java.util.HashSet;
import java.util.Set;

/** REST reconciliation floor and live-ID ledger are separate from unread state. */
public final class DeliveryIndex {
    private DeliveryIndex() {}

    public static boolean newId(long floor, Set<String> observed, long id) {
        return id > floor && !observed.contains(Long.toString(id));
    }

    public static Set<String> observe(Set<String> observed, long id) {
        Set<String> result = new HashSet<>(observed);
        result.add(Long.toString(id));
        return result;
    }

    public static Set<String> compact(Set<String> observed, long floor) {
        Set<String> result = new HashSet<>(observed);
        result.removeIf(value -> Long.parseLong(value) <= floor);
        return result;
    }
}
