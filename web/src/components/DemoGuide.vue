<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- The Demo guide: on a public demo (demo.axti.me, docs/public-demo.md) a visitor arrives with
     no one to show them around, so this says what the demo is and how to try it: the roles with
     their PINs and a one-tap sign-in, a short tour, and a tip for seeing live updates. Docked
     beside the page on a laptop, a bottom sheet on a phone. Closing it is remembered on the
     device; a small button brings it back. Never shown on a club's own RM. -->
<script setup>
import { Compass, LogIn, X } from '@lucide/vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ROLES } from '../../../server/src/auth/permissions.js';
import { DEMO_GUIDE_KEY, demoGuideOpen, demoGuideRoles, rememberDemoGuide } from '../demo.js';
import { useAuthStore } from '../stores/auth.js';
import { useDemoStore } from '../stores/demo.js';
import { useToastsStore } from '../stores/toasts.js';
import { ROLE_HOME } from '../workers.js';

const demo = useDemoStore();
const auth = useAuthStore();
const router = useRouter();
const toasts = useToastsStore();
/** The role being signed in, while it is. */
const signingIn = ref('');

/** How often the guide reads the demo again on a public demo. */
const DEMO_GUIDE_REFRESH_MS = 60_000;

/** @type {Storage | null} */
let storage = null;
try {
  // Reading localStorage itself throws where a browser blocks site storage.
  storage = typeof localStorage === 'undefined' ? null : localStorage;
} catch {
  storage = null;
}

const open = ref(demoGuideOpen(storage));
/** @type {import('vue').Ref<HTMLElement | null>} */
const heading = ref(null);
/** @type {import('vue').Ref<HTMLButtonElement | null>} */
const reopen = ref(null);

const club = computed(() => demo.club);
const shown = computed(() => Boolean(demo.info?.publicDemo && club.value?.todayEventId));
const eventPath = computed(() =>
  club.value ? `/c/${encodeURIComponent(club.value.shortName)}/events/${club.value.todayEventId}` : '',
);
const roles = computed(() =>
  demoGuideRoles(demo.info?.pins).map((r) => ({
    ...r,
    name: ROLES[/** @type {keyof typeof ROLES} */ (r.role)] ?? r.role,
  })),
);
/** @param {string} role */
const nameOf = (role) => roles.value.find((r) => r.role === role)?.name ?? role;

/**
 * Signs in with a role's PIN and opens its screen, as the PIN page would. Done here rather than
 * with a link to the PIN page, which doesn't sign in when that page is already open.
 * @param {{ role: string, pin: string, name: string }} r
 */
async function signIn(r) {
  if (signingIn.value) return;
  signingIn.value = r.role;
  try {
    // The demo starts the day again after the last heat, often with a new event: sign in to
    // today's event as it is now, not as it was when the page opened.
    await demo.load({ force: true });
    const eventId = club.value?.todayEventId;
    if (!eventId) throw new Error('The demo is starting again. Try again in a moment.');
    await auth.workerLogin(eventId, { role: r.role, pin: r.pin });
    const home = ROLE_HOME[/** @type {keyof typeof ROLE_HOME} */ (r.role)];
    await router.push(home ? `${eventPath.value}/${home}` : eventPath.value);
  } catch (err) {
    toasts.error(err);
  } finally {
    signingIn.value = '';
  }
}

/** @param {boolean} value */
async function setOpen(value) {
  open.value = value;
  rememberDemoGuide(storage, value);
  await nextTick();
  (value ? heading.value : reopen.value)?.focus();
}

/** Another tab closed or reopened the guide: follow it. @param {StorageEvent} e */
function onStorage(e) {
  if (e.key === DEMO_GUIDE_KEY || e.key === null) open.value = demoGuideOpen(storage);
}
/** @type {ReturnType<typeof setInterval> | undefined} */
let poll;
onMounted(() => {
  demo.load().catch(() => {});
  window.addEventListener('storage', onStorage);
  // On a public demo, look again now and then, so the links follow the day when it starts again
  // (and the guide appears if the page opened while the demo was being made).
  poll = setInterval(() => {
    // Unknown yet (the first read failed): try again, so the guide still appears.
    const maybePublic = demo.info === null || demo.info.publicDemo;
    if (maybePublic && !signingIn.value) demo.load({ force: true }).catch(() => {});
  }, DEMO_GUIDE_REFRESH_MS);
});
onBeforeUnmount(() => {
  window.removeEventListener('storage', onStorage);
  clearInterval(poll);
});
</script>

<template>
  <aside
    v-if="shown && open"
    class="demo-guide"
    data-open
    aria-labelledby="demo-guide-title"
    data-testid="demo-guide"
  >
    <header class="demo-guide-head">
      <h2 id="demo-guide-title" ref="heading" tabindex="-1">
        <Compass :size="20" aria-hidden="true" />
        Demo guide
      </h2>
      <button class="icon-btn" type="button" aria-label="Close the demo guide" @click="setOpen(false)">
        <X :size="20" aria-hidden="true" />
      </button>
    </header>

    <div class="demo-guide-body">
    <p>
      Welcome to the AXti.me RM demo. Every driver, car and time here is made up, so try anything.
      Cars run by themselves all day. After the last heat the results stay up for 10 minutes, then
      the day starts again and everyone is signed out.
    </p>

    <section class="demo-guide-section" aria-labelledby="demo-guide-roles">
      <h3 id="demo-guide-roles">Try a role</h3>
      <p class="muted">Each volunteer job has its own screen and PIN. Sign in here to skip typing it.</p>
      <ul class="demo-guide-roles" data-testid="demo-guide-roles">
        <li v-for="r in roles" :key="r.role">
          <div class="demo-guide-role">
            <strong>{{ r.name }}</strong>
            <span class="muted">PIN <span class="mono">{{ r.pin }}</span></span>
            <button
              class="btn demo-guide-sign-in"
              type="button"
              :disabled="Boolean(signingIn)"
              :aria-label="`Sign in as ${r.name}`"
              @click="signIn(r)"
            >
              <LogIn :size="16" aria-hidden="true" />
              {{ signingIn === r.role ? 'Signing in…' : 'Sign in' }}
            </button>
          </div>
          <p class="demo-guide-what">{{ r.what }}</p>
        </li>
      </ul>
    </section>

    <section class="demo-guide-section" aria-labelledby="demo-guide-tour">
      <h3 id="demo-guide-tour">A short tour</h3>
      <ol class="demo-guide-tour">
        <li>
          Open the
          <a :href="`${eventPath}/results`" target="_blank" rel="noopener">live results</a>
          in a new tab. Results need no PIN.
        </li>
        <li>Sign in as the {{ nameOf('car_queuer') }} and send a car to the line.</li>
        <li>Watch it start and finish on the results within a couple of minutes.</li>
        <li>Sign in as the {{ nameOf('cone_counter') }}, give a car a cone, and see its time change.</li>
      </ol>
      <p>
        Or just look around: the
        <RouterLink :to="`${eventPath}/announcer`">announcer</RouterLink>,
        <RouterLink :to="`${eventPath}/on-course`">on course</RouterLink> and
        <RouterLink :to="eventPath">event</RouterLink> pages need no PIN either.
      </p>
    </section>

    <p class="demo-guide-tip">
      <strong>Tip:</strong> open two roles side by side, such as the {{ nameOf('car_queuer') }} on a
      phone and the {{ nameOf('time_keeper') }} on a laptop, to watch changes arrive live. One
      browser holds one sign-in, so use a private window or another device for the second role.
    </p>
    </div>
  </aside>
  <button
    v-else-if="shown"
    ref="reopen"
    class="btn demo-guide-reopen"
    type="button"
    data-testid="demo-guide-reopen"
    @click="setOpen(true)"
  >
    <Compass :size="18" aria-hidden="true" />
    Demo guide
  </button>
</template>

<style scoped>
.demo-guide {
  display: flex;
  flex-direction: column;
  min-height: 0;
  font-size: var(--font-size-1);
  background: var(--color-surface);
}
.demo-guide p,
.demo-guide h2,
.demo-guide h3,
.demo-guide ul,
.demo-guide ol {
  margin: 0;
}
.demo-guide-head {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
  border-bottom: var(--border-width) solid var(--color-border-subtle);
}
.demo-guide-head h2 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-3);
}
.demo-guide-head h2 svg {
  color: var(--color-accent);
}
.demo-guide-head h2:focus:not(:focus-visible) {
  outline: none;
}
.demo-guide-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-4);
  min-height: 0;
  padding: var(--space-4);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.demo-guide-section {
  display: grid;
  gap: var(--space-2);
}
.demo-guide h3 {
  font-size: var(--font-size-2);
}
.demo-guide-roles {
  display: grid;
  gap: var(--space-3);
  padding: 0;
  list-style: none;
}
.demo-guide-role {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
}
.demo-guide-sign-in {
  margin-inline-start: auto;
  gap: var(--space-1);
}
.demo-guide-what {
  color: var(--color-text-muted);
}
.demo-guide-tour {
  display: grid;
  gap: var(--space-2);
  padding-inline-start: var(--space-5);
}
.demo-guide-tip {
  padding: var(--space-3);
  border-radius: var(--radius-2);
  background: var(--color-accent-soft);
}
.demo-guide-reopen {
  position: fixed;
  z-index: 25;
  right: var(--space-4);
  bottom: var(--space-4);
  gap: var(--space-2);
  box-shadow: var(--shadow-2);
}

/* A phone or half a laptop: a sheet over the bottom of the page. */
@media (max-width: 59.99rem) {
  .demo-guide {
    position: fixed;
    z-index: 25;
    inset-inline: 0;
    bottom: 0;
    max-height: var(--demo-guide-sheet-height);
    border-top: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-3) var(--radius-3) 0 0;
    box-shadow: var(--shadow-2);
  }
}

/* A laptop: docked beside the page (the grid is on .app-frame in base.css). */
@media (min-width: 60rem) {
  .demo-guide {
    position: sticky;
    top: 0;
    height: 100dvh;
    border-left: var(--border-width) solid var(--color-border);
  }
}

@media print {
  .demo-guide,
  .demo-guide-reopen {
    display: none;
  }
}
</style>
