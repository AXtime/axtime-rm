<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The Server settings area: a menu of its pages beside the page, so the computer's jobs (timer,
     backups, updates, clubs) are one place instead of buttons on the club chooser. The menu is a
     column on a tablet or laptop and a strip of tabs above the page on a phone. -->
<script setup>
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { serverNav } from '../serverOverview.js';
import { useAuthStore } from '../stores/auth.js';

const auth = useAuthStore();
const route = useRoute();
const nav = computed(() => serverNav((p) => auth.can(p)));

/** @param {string} to */
const current = (to) => (route.path === to ? 'page' : undefined);
</script>

<template>
  <div class="server-shell">
    <nav class="server-nav" aria-label="Server settings">
      <p class="server-nav-title">Server settings</p>
      <ul>
        <li v-for="item in nav.main" :key="item.to">
          <RouterLink :to="item.to" class="server-nav-link" :aria-current="current(item.to)">
            <component :is="item.icon" :size="18" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </li>
      </ul>
      <ul v-if="nav.more.length" class="server-nav-more">
        <li v-for="item in nav.more" :key="item.to">
          <RouterLink :to="item.to" class="server-nav-link">
            <component :is="item.icon" :size="18" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </RouterLink>
        </li>
      </ul>
    </nav>
    <div class="server-page">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.server-shell {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.server-nav ul {
  display: flex;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.server-nav-title {
  display: none;
}
.server-nav-link {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--tap-target);
  padding: 0 var(--space-3);
  border-radius: var(--radius-2);
  color: var(--color-text);
  text-decoration: none;
  white-space: nowrap;
}
.server-nav-link:hover {
  background: var(--color-surface-2);
}
.server-nav-link[aria-current='page'] {
  background: var(--color-accent-soft);
  color: var(--color-text);
  font-weight: 700;
  box-shadow: inset 3px 0 0 var(--color-accent);
}
.server-page {
  flex: 1;
  min-width: 0;
}
/* Phones: the menu scrolls sideways above the page. */
@media (max-width: 47.99rem) {
  .server-nav {
    overflow-x: auto;
    margin: calc(-1 * var(--space-4)) calc(-1 * var(--space-4)) 0;
    padding: var(--space-1) var(--space-4);
    background: var(--color-surface);
    border-bottom: var(--border-width) solid var(--color-border);
    scrollbar-width: thin;
  }
  /* Both lists in one row that scrolls sideways, the occasional jobs after the main pages. */
  .server-nav {
    display: flex;
    gap: var(--space-1);
  }
  .server-nav-more .server-nav-link {
    color: var(--color-text-muted);
  }
  .server-nav-link[aria-current='page'] {
    box-shadow: inset 0 -3px 0 var(--color-accent);
  }
}
/* A tablet or wider: the menu is a column, with the occasional jobs under a line. */
@media (min-width: 48rem) {
  .server-shell {
    flex-direction: row;
    align-items: flex-start;
    gap: var(--space-5);
  }
  .server-nav {
    position: sticky;
    top: var(--space-4);
    flex: 0 0 13rem;
    padding: var(--space-3) var(--space-2);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-3);
  }
  .server-nav ul {
    flex-direction: column;
  }
  .server-nav-title {
    display: block;
    margin: 0 var(--space-3) var(--space-2);
    font-size: var(--font-size-0);
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--color-text-muted);
  }
  .server-nav .server-nav-more {
    margin-top: var(--space-3);
    padding-top: var(--space-3);
    border-top: var(--border-width) solid var(--color-border-subtle);
  }
  .server-nav-more .server-nav-link {
    color: var(--color-text-muted);
    font-size: var(--font-size-1);
  }
}
</style>
