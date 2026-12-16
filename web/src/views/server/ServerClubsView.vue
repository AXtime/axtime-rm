<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Server settings, Clubs: the clubs on this computer, and adding one (new, from an RM 2 backup,
     or the demo club). Only the install's owner sees it. -->
<script setup>
import { ChevronRight, FileInput, FlaskConical, Plus } from '@lucide/vue';
import { onMounted, ref } from 'vue';
import EmptyState from '../../components/EmptyState.vue';
import PageHeader from '../../components/PageHeader.vue';
import ServerShell from '../../components/ServerShell.vue';
import { useClubsStore } from '../../stores/clubs.js';

const clubs = useClubsStore();
const error = ref('');

onMounted(async () => {
  try {
    await clubs.load({ force: true });
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  }
});
</script>

<template>
  <ServerShell>
    <section class="stack">
      <PageHeader title="Clubs" description="Every club on this computer. Each club's own settings are in its menu.">
        <template #actions>
          <RouterLink class="btn btn-primary" to="/clubs/new">
            <Plus :size="18" aria-hidden="true" /> Add a club
          </RouterLink>
        </template>
      </PageHeader>
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <EmptyState v-else-if="clubs.items.length === 0" title="No clubs yet" />
      <ul v-else class="club-list" data-testid="server-clubs">
        <li v-for="club in clubs.items" :key="club.id">
          <RouterLink class="card club" :to="`/c/${club.shortName}`">
            <span class="club-name">{{ club.name }}</span>
            <span class="muted club-address">/c/{{ club.shortName }}</span>
            <ChevronRight class="club-go" :size="20" aria-hidden="true" />
          </RouterLink>
        </li>
      </ul>
      <div class="card stack">
        <h2 class="more-title">Bring in a club</h2>
        <p class="muted">From an RM 2 backup, or the demo club to show people around.</p>
        <p class="row">
          <RouterLink class="btn" to="/import-rm"><FileInput :size="18" aria-hidden="true" /> Import from RM 2</RouterLink>
          <RouterLink class="btn" to="/demo"><FlaskConical :size="18" aria-hidden="true" /> Demo club</RouterLink>
        </p>
      </div>
    </section>
  </ServerShell>
</template>

<style scoped>
.club-list {
  display: grid;
  gap: var(--space-3);
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr));
  margin-bottom: 0;
  padding: 0;
  list-style: none;
}
.club {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0 var(--space-3);
  color: var(--color-text);
  text-decoration: none;
}
.club-name {
  font-size: var(--font-size-3);
  font-weight: 600;
}
.club-address {
  grid-row: 2;
  font-size: var(--font-size-1);
}
.club-go {
  grid-row: 1 / 3;
  grid-column: 2;
}
.more-title {
  font-size: var(--font-size-3);
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
