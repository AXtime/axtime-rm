<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Server settings, Timer: the timing hardware's connection, which belongs to this computer, so it
     can be set up before race day. The live timer log, course fixes and recordings stay on the
     event's Hardware page; trying a new timer or cable is the Timer test. -->
<script setup>
import PageHeader from '../../components/PageHeader.vue';
import ServerHardwareCard from '../../components/ServerHardwareCard.vue';
import ServerShell from '../../components/ServerShell.vue';
</script>

<template>
  <ServerShell>
    <section class="stack">
      <PageHeader
        title="Timer"
        description="How this computer talks to the timing hardware. Set it up any day; it stays with this computer."
      />
      <div class="timer-grid">
        <ServerHardwareCard />
        <aside class="card stack timer-side">
          <h2 class="side-title">Trying a new timer or cable?</h2>
          <p class="muted">
            The timer test records what the timer sends, without an event, so you can see it works
            before race day.
          </p>
          <p><RouterLink class="btn" to="/timer-test">Record a timer test</RouterLink></p>
          <p class="muted">
            On race day, the event's Hardware page shows the timer log, fixes the cars on course
            and keeps the recordings.
          </p>
        </aside>
      </div>
    </section>
  </ServerShell>
</template>

<style scoped>
.timer-grid {
  display: grid;
  gap: var(--space-4);
  align-items: start;
}
@media (min-width: 70rem) {
  .timer-grid {
    grid-template-columns: minmax(0, 1fr) 18rem;
  }
}
.side-title {
  font-size: var(--font-size-2);
}
</style>
