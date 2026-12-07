<script setup lang="ts">
/**
 * Low-definition picture of a collection in progress, drawn on a pixel grid: a magnifier
 * sweeping a browser window while the sources are read (`search`), then a scan line going
 * down a chat while the AI sorts (`sort`). Decorative: the stage is said in text by the
 * caller. Still under prefers-reduced-motion.
 */
defineProps<{ stage: 'search' | 'sort' }>()

/** Lines of text in the browser window: [x, y, width]. */
const TEXT = [
  [8, 12, 34],
  [8, 16, 46],
  [8, 20, 28],
  [8, 26, 42],
  [8, 30, 22],
] as const
/** Chat bubbles: [x, y, width, side]. */
const BUBBLES = [
  [6, 9, 30, 'left'],
  [26, 16, 32, 'right'],
  [6, 23, 24, 'left'],
  [30, 30, 28, 'right'],
] as const
</script>

<template>
  <svg
    class="scene"
    :data-stage="stage"
    viewBox="0 0 64 40"
    width="192"
    height="120"
    shape-rendering="crispEdges"
    aria-hidden="true"
    focusable="false"
  >
    <!-- Window: frame and title bar, three dots. -->
    <rect class="paper" x="2" y="2" width="60" height="36" />
    <rect class="ink" x="2" y="2" width="60" height="5" />
    <rect class="ink" x="2" y="2" width="1" height="36" />
    <rect class="ink" x="61" y="2" width="1" height="36" />
    <rect class="ink" x="2" y="37" width="60" height="1" />
    <rect class="paper" x="4" y="4" width="1" height="1" />
    <rect class="paper" x="6" y="4" width="1" height="1" />
    <rect class="paper" x="8" y="4" width="1" height="1" />

    <template v-if="stage === 'search'">
      <rect v-for="[x, y, w] in TEXT" :key="y" class="line" :x="x" :y="y" :width="w" height="2" />
      <!-- Magnifier: a pixel ring and its handle, moved in steps along the lines. -->
      <g class="lens">
        <rect class="glass" x="1" y="1" width="7" height="7" />
        <rect class="accent" x="3" y="0" width="3" height="1" />
        <rect class="accent" x="3" y="8" width="3" height="1" />
        <rect class="accent" x="0" y="3" width="1" height="3" />
        <rect class="accent" x="8" y="3" width="1" height="3" />
        <rect class="accent" x="1" y="1" width="2" height="2" />
        <rect class="accent" x="6" y="1" width="2" height="2" />
        <rect class="accent" x="1" y="6" width="2" height="2" />
        <rect class="accent" x="6" y="6" width="2" height="2" />
        <rect class="glass" x="2" y="2" width="1" height="1" />
        <rect class="glass" x="6" y="2" width="1" height="1" />
        <rect class="glass" x="2" y="6" width="1" height="1" />
        <rect class="glass" x="6" y="6" width="1" height="1" />
        <rect class="shine" x="3" y="3" width="1" height="1" />
        <rect class="ink" x="8" y="8" width="2" height="2" />
        <rect class="ink" x="10" y="10" width="2" height="2" />
      </g>
    </template>

    <template v-else>
      <!-- The glow of the scan line passes under the bubbles; the line, over them. -->
      <g class="scan">
        <rect class="glow" x="3" y="0" width="58" height="3" />
      </g>
      <g v-for="[x, y, w, side] in BUBBLES" :key="y" :class="['bubble', side]">
        <rect :x="x" :y="y" :width="w" height="5" />
        <rect :x="side === 'left' ? x + 1 : x + w - 2" :y="y + 5" width="1" height="1" />
        <rect class="words" :x="x + 2" :y="y + 2" :width="w - 6" height="1" />
      </g>
      <!-- Scan line, going down the chat in steps. -->
      <g class="scan">
        <rect class="accent" x="3" y="3" width="58" height="1" />
      </g>
    </template>
  </svg>
</template>

<style scoped>
.scene {
  display: block;
  flex: none;
  image-rendering: pixelated;
}

.paper {
  fill: var(--color-surface);
}

.ink {
  fill: var(--color-text);
}

.line {
  fill: var(--color-border);
}

.accent {
  fill: var(--color-accent-text);
}

.glass {
  fill: var(--color-accent-soft);
}

.shine {
  fill: var(--color-surface);
}

.bubble.left {
  fill: var(--color-border);
}

.bubble.right {
  fill: var(--color-kind-conversation);
}

.bubble .words {
  fill: var(--color-surface);
}

.glow {
  fill: var(--color-accent-soft);
}

/* Few frames per second on purpose: it reads as a little game screen, not a spinner. */
.lens {
  animation: sweep 4.8s steps(1, end) infinite;
}

.scan {
  animation: scan 2.4s steps(12, end) infinite;
}

@keyframes sweep {
  0% {
    transform: translate(6px, 9px);
  }
  12.5% {
    transform: translate(16px, 10px);
  }
  25% {
    transform: translate(28px, 12px);
  }
  37.5% {
    transform: translate(40px, 14px);
  }
  50% {
    transform: translate(34px, 20px);
  }
  62.5% {
    transform: translate(22px, 22px);
  }
  75% {
    transform: translate(10px, 24px);
  }
  87.5% {
    transform: translate(18px, 17px);
  }
}

@keyframes scan {
  from {
    transform: translate(0, 6px);
  }
  to {
    transform: translate(0, 36px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .lens {
    animation: none;
    transform: translate(28px, 12px);
  }

  .scan {
    animation: none;
    transform: translate(0, 18px);
  }
}

@media (forced-colors: active) {
  .paper,
  .shine,
  .glass,
  .bubble .words {
    fill: Canvas;
  }

  .ink,
  .line,
  .bubble.left,
  .bubble.right {
    fill: CanvasText;
  }

  .accent,
  .glow {
    fill: Highlight;
  }
}
</style>
