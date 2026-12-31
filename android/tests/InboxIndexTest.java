import com.github.gotify.InboxIndex;
import java.util.HashSet;
import java.util.Set;

public class InboxIndexTest {
    public static void main(String[] args) {
        Set<String> index = new HashSet<>();
        for (int i = 1; i <= 500; i++) index = InboxIndex.add(index, i, i % 2);
        index = InboxIndex.add(index, 500, 0);
        assert InboxIndex.count(index, -1) == 500;
        assert InboxIndex.count(index, 0) == 250;
        Set<String> after = InboxIndex.markRead(index, 0);
        assert index.size() == 500;
        assert InboxIndex.count(after, 0) == 0;
        assert InboxIndex.count(after, 1) == 250;
        after = InboxIndex.add(after, 501, 1);
        assert after.size() == 251;
        after = InboxIndex.markOne(after, 501, 0);
        assert after.size() == 251;
        after = InboxIndex.markOne(after, 501, 1);
        assert after.size() == 250;
        assert InboxIndex.markRead(after, -1).isEmpty();
        System.out.println("PASS: 9 unread index assertions, including backlog, duplicate IDs and scoped reads");
    }
}
