package com.generationliaison.app;

import org.junit.Test;
import static org.junit.Assert.*;

public class LostPersonFixBufferTest {
    private LostPersonFixBuffer.Fix fix(float accuracy, long seconds) {
        return new LostPersonFixBuffer.Fix(48, 2, accuracy, 1000, seconds * 1000000000L);
    }

    @Test
    public void returnsBestStillFreshFixAtEndOfCapture() {
        LostPersonFixBuffer buffer = new LostPersonFixBuffer();
        LostPersonFixBuffer.Fix old = fix(20, 1);
        LostPersonFixBuffer.Fix recent = fix(40, 9);
        LostPersonFixBuffer.Fix lessAccurate = fix(50, 10);
        buffer.add(old, 1000000000L);
        buffer.add(recent, 9000000000L);
        buffer.add(lessAccurate, 10000000000L);
        assertSame(old, buffer.best(10000000000L));
        assertSame(recent, buffer.best(12000000000L));
        assertNull(buffer.best(21000000000L));
    }

    @Test
    public void boundedBufferDiscardsOldestAndCanBeCleared() {
        LostPersonFixBuffer buffer = new LostPersonFixBuffer();
        LostPersonFixBuffer.Fix oldest = fix(1, 1);
        buffer.add(oldest, 1000000000L);
        for (int i = 0; i < 128; i++) buffer.add(fix(20, 2), 2000000000L);
        assertNotSame(oldest, buffer.best(2000000000L));
        buffer.clear();
        assertNull(buffer.best(2000000000L));
    }
}
