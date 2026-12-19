<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- A row of stat tiles that wraps to fit the screen (phase-18). -->
<template>
  <ul class="stat-tiles"><slot /></ul>
</template>

<style scoped>
.stat-tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 8.5rem), 1fr));
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
