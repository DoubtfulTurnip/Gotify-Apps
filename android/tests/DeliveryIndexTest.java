import com.github.gotify.DeliveryIndex;
import java.util.Set;

public class DeliveryIndexTest {
    public static void main(String[] args) {
        long floor = 100;
        Set<String> observed = Set.of();
        assert DeliveryIndex.newId(floor, observed, 115);
        observed = DeliveryIndex.observe(observed, 115);
        assert !DeliveryIndex.newId(floor, observed, 115);
        assert DeliveryIndex.newId(floor, observed, 101);
        observed = DeliveryIndex.observe(observed, 101);
        // After a successful complete scan, compact only IDs included in that scan.
        floor = 110;
        observed = DeliveryIndex.compact(observed, floor);
        assert observed.equals(Set.of("115"));
        assert !DeliveryIndex.newId(floor, observed, 101);
        assert !DeliveryIndex.newId(floor, observed, 115);
        assert DeliveryIndex.newId(floor, observed, 111);
        assert DeliveryIndex.compact(observed, 115).isEmpty();
        System.out.println("PASS: gap recovery, live/REST deduplication, safe compaction");
    }
}
