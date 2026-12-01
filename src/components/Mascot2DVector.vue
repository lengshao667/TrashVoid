<script setup>
import { computed, getCurrentInstance } from 'vue'

const props = defineProps({
  size: { type: Number, default: 120 },
  mode: { type: String, default: 'idle' }, // idle | scanning | ready | cleaning | success | alert | runner
  blinking: Boolean,
  feeding: Boolean,
  headband: Boolean,
  runnerPose: { type: String, default: 'idle' }, // idle | running | takeoff | rising | falling | landing
  runnerDistance: { type: Number, default: 0 },
  runnerSucking: Boolean,
  reduced: Boolean
})

const uid = 'm2d-' + (getCurrentInstance()?.uid ?? Math.random().toString(36).slice(2, 8))

const isSuck = computed(() => props.mode === 'cleaning' || props.feeding || props.runnerSucking)
const isScan = computed(() => props.mode === 'scanning')
const isSuccess = computed(() => props.mode === 'success')
const isAlert = computed(() => props.mode === 'alert')
const isRunner = computed(() => props.mode === 'runner')

// Procedural runner stride kinematics (purely prop-driven, zero internal timers!)
const stride = computed(() => {
  if (!isRunner.value || props.reduced) return 0
  return Math.sin(props.runnerDistance * 0.085)
})

const runnerSquash = computed(() => {
  if (!isRunner.value || props.reduced) return { sx: 1, sy: 1, tilt: 0 }
  if (props.runnerPose === 'takeoff') return { sx: 1.14, sy: 0.86, tilt: -4 }
  if (props.runnerPose === 'rising') return { sx: 0.91, sy: 1.11, tilt: -9 }
  if (props.runnerPose === 'falling') return { sx: 0.96, sy: 1.05, tilt: 5 }
  if (props.runnerPose === 'landing') return { sx: 1.18, sy: 0.84, tilt: 2 }
  if (props.runnerPose === 'running') return { sx: 1, sy: 1, tilt: 7 + stride.value * 3.5 }
  return { sx: 1, sy: 1, tilt: 0 }
})

const runnerLeftArm = computed(() => {
  if (props.runnerSucking) return 38
  if (props.runnerPose === 'rising' || props.runnerPose === 'falling') return 52
  if (props.runnerPose === 'running') return -10 + stride.value * 36
  return -16
})

const runnerRightArm = computed(() => {
  if (props.runnerSucking) return -38
  if (props.runnerPose === 'rising' || props.runnerPose === 'falling') return -52
  if (props.runnerPose === 'running') return 10 + stride.value * 36
  return 16
})

const runnerLeftFoot = computed(() => {
  if (props.runnerPose === 'rising' || props.runnerPose === 'falling') return { rot: 22, y: -5 }
  if (props.runnerPose === 'running') return { rot: stride.value * 30, y: Math.max(0, -stride.value) * -9 }
  return { rot: 0, y: 0 }
})

const runnerRightFoot = computed(() => {
  if (props.runnerPose === 'rising' || props.runnerPose === 'falling') return { rot: -22, y: -5 }
  if (props.runnerPose === 'running') return { rot: -stride.value * 30, y: Math.max(0, stride.value) * -9 }
  return { rot: 0, y: 0 }
})

const lookX = computed(() => {
  if (isRunner.value) return 5.5
  if (isScan.value) return -4.5
  return 0
})

const lookY = computed(() => {
  if (isScan.value) return 2
  return 0
})

const showHeadband = computed(() => props.headband || isRunner.value)
const ribbonWave = computed(() => (props.reduced ? 0 : Math.sin(props.runnerDistance * 0.09) * 11))
</script>

<template>
  <svg
    class="mascot2d-svg"
    :class="[
      `m2d-mode-${mode}`,
      {
        'm2d-suck': isSuck,
        'm2d-scan': isScan,
        'm2d-success': isSuccess,
        'm2d-alert': isAlert,
        'm2d-runner': isRunner,
        'm2d-reduced': reduced
      }
    ]"
    :width="size"
    :height="size"
    viewBox="-155 -168 310 330"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <radialGradient :id="`body-${uid}`" cx="46%" cy="24%" r="76%">
        <stop offset="0%" stop-color="#FFFFFF" />
        <stop offset="68%" stop-color="#F8FAFF" />
        <stop offset="92%" stop-color="#E6EEFF" />
        <stop offset="100%" stop-color="#D7E4FF" />
      </radialGradient>

      <linearGradient :id="`limb-${uid}`" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" />
        <stop offset="100%" stop-color="#DFE9FF" />
      </linearGradient>

      <radialGradient :id="`bh-${uid}`" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#09102A" stop-opacity="1" />
        <stop offset="32%" stop-color="#1D4ED8" stop-opacity="0.92" />
        <stop offset="60%" stop-color="#3B82F6" stop-opacity="0.52" />
        <stop offset="84%" stop-color="#60A5FA" stop-opacity="0.16" />
        <stop offset="100%" stop-color="#93C5FD" stop-opacity="0" />
      </radialGradient>

      <linearGradient :id="`arcA-${uid}`" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
        <stop offset="100%" stop-color="#BFDBFE" stop-opacity="0.35" />
      </linearGradient>

      <linearGradient :id="`arcB-${uid}`" x1="100%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#93C5FD" stop-opacity="0.95" />
        <stop offset="100%" stop-color="#E0F2FE" stop-opacity="0.2" />
      </linearGradient>
    </defs>

    <!-- Main articulated body rig -->
    <g
      class="m2d-rig"
      :transform="isRunner ? `rotate(${runnerSquash.tilt}) scale(${runnerSquash.sx} ${runnerSquash.sy})` : undefined"
    >
      <!-- === FEET === -->
      <g
        class="m2d-foot m2d-foot-left"
        :transform="isRunner ? `translate(-36, ${98 + runnerLeftFoot.y}) rotate(${runnerLeftFoot.rot})` : 'translate(-36, 98)'"
      >
        <ellipse cx="0" cy="0" rx="22" ry="13" :fill="`url(#limb-${uid})`" stroke="#C4D6FA" stroke-width="3" />
      </g>
      <g
        class="m2d-foot m2d-foot-right"
        :transform="isRunner ? `translate(36, ${98 + runnerRightFoot.y}) rotate(${runnerRightFoot.rot})` : 'translate(36, 98)'"
      >
        <ellipse cx="0" cy="0" rx="22" ry="13" :fill="`url(#limb-${uid})`" stroke="#C4D6FA" stroke-width="3" />
      </g>

      <!-- === LEFT ARM (holds magnifying glass in scanning mode!) === -->
      <g
        class="m2d-arm-pivot m2d-arm-left"
        :transform="isRunner ? `translate(-92, 14) rotate(${runnerLeftArm})` : 'translate(-92, 14)'"
      >
        <g class="m2d-arm-swing-left">
          <ellipse cx="-18" cy="0" rx="26" ry="14" :fill="`url(#limb-${uid})`" stroke="#C4D6FA" stroke-width="3" />
          <!-- Detective Magnifying Glass in scanning/inspect mode -->
          <g v-if="isScan" class="m2d-magnifier" transform="translate(-32, -8) rotate(-24)">
            <line x1="0" y1="0" x2="0" y2="38" stroke="#92400E" stroke-width="10" stroke-linecap="round" />
            <line x1="0" y1="0" x2="0" y2="38" stroke="#D97706" stroke-width="5.5" stroke-linecap="round" />
            <circle cx="0" cy="-28" r="29" fill="rgba(224, 242, 254, 0.72)" stroke="#1E293B" stroke-width="7.5" />
            <circle cx="0" cy="-28" r="26" fill="none" stroke="#F59E0B" stroke-width="4" />
            <path d="M -14 -36 Q -6 -48 10 -42" fill="none" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round" />
          </g>
        </g>
      </g>

      <!-- === RIGHT ARM === -->
      <g
        class="m2d-arm-pivot m2d-arm-right"
        :transform="isRunner ? `translate(92, 14) rotate(${runnerRightArm})` : 'translate(92, 14)'"
      >
        <g class="m2d-arm-swing-right">
          <ellipse cx="18" cy="0" rx="26" ry="14" :fill="`url(#limb-${uid})`" stroke="#C4D6FA" stroke-width="3" />
        </g>
      </g>

      <!-- === MAIN PLUMP ROUND MOCHI DUMPLING BODY === -->
      <ellipse cx="0" cy="4" rx="105" ry="98" :fill="`url(#body-${uid})`" stroke="#BFD2F6" stroke-width="3.8" />
      <!-- Top glossy forehead highlight -->
      <ellipse cx="0" cy="-60" rx="56" ry="18" fill="rgba(255, 255, 255, 0.9)" />

      <!-- === RUNNER HEADBAND (matching V2 Parkour2DStage!) === -->
      <g v-if="showHeadband">
        <path d="M -88 -48 Q 0 -66 88 -48 L 96 -31 Q 0 -48 -96 -31 Z" fill="#2563EB" />
        <circle cx="0" cy="-48" r="9.5" fill="#FFFFFF" />
        <circle cx="0" cy="-48" r="4.8" fill="#0EA5E9" />
        <!-- Fluttering headband ribbon tails -->
        <path
          :d="`M -90 -40 Q -120 ${-50 + ribbonWave} -144 ${-32 + ribbonWave * 1.2}`"
          fill="none"
          stroke="#2563EB"
          stroke-width="10"
          stroke-linecap="round"
        />
        <path
          :d="`M -91 -35 Q -116 ${-28 - ribbonWave * 0.8} -136 ${-16 - ribbonWave}`"
          fill="none"
          stroke="#60A5FA"
          stroke-width="7"
          stroke-linecap="round"
        />
      </g>

      <!-- === DETECTIVE CAP IN SCANNING MODE (matching V2 Detective Studio!) === -->
      <g v-if="isScan" transform="translate(0, -82)">
        <path d="M -86 16 Q 0 -2 86 16 Q 0 30 -86 16 Z" fill="#7C502C" stroke="#3B210E" stroke-width="3.2" />
        <path d="M -62 12 C -58 -38, 58 -38, 62 12 Q 0 21 -62 12 Z" fill="#B68252" stroke="#3B210E" stroke-width="3.5" />
        <path d="M -32 -18 L -38 14 M 0 -26 L 0 15 M 32 -18 L 38 14" stroke="#6E4423" stroke-width="3" opacity="0.6" />
        <path d="M -54 -3 Q 0 -12 54 -3" fill="none" stroke="#6E4423" stroke-width="3" opacity="0.6" />
        <circle cx="0" cy="-28" r="5.5" fill="#5B3519" stroke="#3B210E" stroke-width="2.5" />
      </g>

      <!-- === ALERT SIREN BEACON IN ALERT MODE === -->
      <g v-if="isAlert" class="m2d-siren" transform="translate(0, -104)">
        <circle cx="0" cy="-12" r="34" fill="rgba(239, 68, 68, 0.24)" />
        <path d="M -18 8 L -13 -18 C -11 -28, 11 -28, 13 -18 L 18 8 Z" fill="#EF4444" stroke="#7F1D1D" stroke-width="3.5" />
        <rect x="-24" y="5" width="48" height="12" rx="5" fill="#1E293B" />
        <path d="M -6 -16 L -3 -4" stroke="#FCA5A5" stroke-width="4" stroke-linecap="round" />
      </g>

      <!-- === SIGNATURE SOFT-PINK OVAL BLUSH CHEEKS === -->
      <ellipse cx="-63" cy="2" rx="21" ry="11" transform="rotate(-9 -63 2)" fill="#FFD0DE" :opacity="isSuccess ? 0.95 : 0.8" />
      <ellipse cx="63" cy="2" rx="21" ry="11" transform="rotate(9 63 2)" fill="#FFD0DE" :opacity="isSuccess ? 0.95 : 0.8" />

      <!-- === COVER-ICON GLOSSY DEEP-NAVY OVAL EYES === -->
      <g class="m2d-face-gaze" :transform="`translate(${lookX}, ${lookY})`">
        <template v-if="blinking">
          <path d="M -58 -24 Q -42 -42 -26 -24" fill="none" stroke="#131B36" stroke-width="8.5" stroke-linecap="round" />
          <path d="M 26 -24 Q 42 -42 58 -24" fill="none" stroke="#131B36" stroke-width="8.5" stroke-linecap="round" />
        </template>
        <template v-else>
          <g transform="translate(-42, -26) rotate(-5)" :class="{ 'm2d-eye-star': isSuccess }">
            <ellipse cx="0" cy="0" rx="18.5" ry="21.5" fill="#131B36" />
            <circle cx="6.4" cy="-6.8" :r="isSuccess ? 7.8 : 6.8" fill="#FFFFFF" />
            <circle cx="-5.2" cy="7.6" r="3.1" fill="#D6E0F0" />
          </g>
          <g transform="translate(42, -26) rotate(5)" :class="{ 'm2d-eye-star': isSuccess }">
            <ellipse cx="0" cy="0" rx="18.5" ry="21.5" fill="#131B36" />
            <circle cx="6.4" cy="-6.8" :r="isSuccess ? 7.8 : 6.8" fill="#FFFFFF" />
            <circle cx="-5.2" cy="7.6" r="3.1" fill="#D6E0F0" />
          </g>
          <!-- Determined suction eyebrows during cleaning / runner suction -->
          <g v-if="isSuck">
            <path d="M -60 -52 L -26 -44" stroke="#131B36" stroke-width="6.5" stroke-linecap="round" />
            <path d="M 60 -52 L 26 -44" stroke="#131B36" stroke-width="6.5" stroke-linecap="round" />
          </g>
        </template>
      </g>

      <!-- === EXPRESSIVE 2D MOUTH === -->
      <g :transform="`translate(${lookX * 0.45}, ${lookY * 0.35 - 10})`">
        <g v-if="isSuck">
          <ellipse cx="0" cy="4" rx="14" ry="12" fill="#141C36" />
          <ellipse cx="0" cy="9" rx="8" ry="5" fill="#FB7185" />
        </g>
        <circle v-else-if="isAlert" cx="0" cy="3" r="8.5" fill="#141C36" />
        <path v-else-if="isScan" d="M -11 3 Q 0 8 12 0" fill="none" stroke="#131B36" stroke-width="7" stroke-linecap="round" />
        <path v-else d="M -16 -2 Q 0 13 16 -2" fill="none" stroke="#131B36" stroke-width="8.5" stroke-linecap="round" />
      </g>

      <!-- === SIGNATURE SPINNING BELLY BLACK-HOLE VORTEX === -->
      <g class="m2d-vortex-wrap" :transform="`translate(0, 48) scale(${isSuck ? 1.28 : 1})`">
        <circle cx="0" cy="0" r="42" :fill="`url(#bh-${uid})`" />
        <g class="m2d-vortex-spin">
          <path d="M 10 -28 A 28 28 0 0 0 -24 10 A 18 18 0 0 0 12 14" fill="none" :stroke="`url(#arcA-${uid})`" stroke-width="5.2" stroke-linecap="round" />
          <path d="M -10 28 A 28 28 0 0 0 24 -10 A 18 18 0 0 0 -12 -14" fill="none" :stroke="`url(#arcB-${uid})`" stroke-width="4.6" stroke-linecap="round" />
          <circle cx="-36" cy="2" r="5" fill="#60A5FA" opacity="0.88" />
          <circle cx="34" cy="-4" r="3.6" fill="#93C5FD" opacity="0.85" />
          <circle cx="24" cy="30" r="4.4" fill="#3B82F6" opacity="0.82" />
          <circle cx="-20" cy="-31" r="3.2" fill="#60A5FA" opacity="0.78" />
        </g>
        <circle cx="0" cy="0" r="15.5" fill="#060B1E" />
        <circle cx="0" cy="0" r="16.5" fill="none" stroke="#60A5FA" stroke-width="2" opacity="0.78" />
      </g>

      <!-- === SUCCESS CELEBRATION SPARKLES === -->
      <g v-if="isSuccess && !reduced" class="m2d-celebrate-stars">
        <path d="M -118 -72 L -113 -86 L -108 -72 L -94 -67 L -108 -62 L -113 -48 L -118 -62 L -132 -67 Z" fill="#2563EB" />
        <path d="M 116 -82 L 120 -94 L 124 -82 L 136 -78 L 124 -74 L 120 -62 L 116 -74 L 104 -78 Z" fill="#0EA5E9" />
        <circle cx="122" cy="-32" r="5" fill="#38BDF8" />
        <circle cx="-116" cy="-26" r="4.5" fill="#60A5FA" />
      </g>
    </g>
  </svg>
</template>

<style scoped>
.mascot2d-svg {
  display: block;
  overflow: visible;
  pointer-events: none;
  user-select: none;
}

/* Smooth belly black-hole vortex rotation */
.m2d-vortex-spin {
  transform-box: fill-box;
  transform-origin: center;
  animation: m2d-spin 4.6s linear infinite;
}
.m2d-suck .m2d-vortex-spin {
  animation-duration: 0.72s;
}
.m2d-runner .m2d-vortex-spin {
  animation-duration: 2.2s;
}
.m2d-runner.m2d-suck .m2d-vortex-spin {
  animation-duration: 0.65s;
}

/* Articulated arm swings synced to each mode (idle, scanning, cleaning, success) */
.m2d-arm-swing-left,
.m2d-arm-swing-right {
  transform-box: fill-box;
  transform-origin: center;
}
.m2d-mode-idle .m2d-arm-swing-left { animation: m2d-arm-idle-l 2.4s ease-in-out infinite; }
.m2d-mode-idle .m2d-arm-swing-right { animation: m2d-arm-idle-r 2.4s ease-in-out infinite; }
.m2d-mode-ready .m2d-arm-swing-right { animation: m2d-arm-greet 1.3s ease-in-out infinite; }
.m2d-mode-scanning .m2d-arm-swing-left { animation: m2d-arm-inspect 2.2s ease-in-out infinite; }
.m2d-mode-cleaning .m2d-arm-swing-left,
.m2d-suck:not(.m2d-runner) .m2d-arm-swing-left { animation: m2d-arm-suck-l 0.68s ease-in-out infinite; }
.m2d-mode-cleaning .m2d-arm-swing-right,
.m2d-suck:not(.m2d-runner) .m2d-arm-swing-right { animation: m2d-arm-suck-r 0.68s ease-in-out infinite; }
.m2d-mode-success .m2d-arm-swing-left { animation: m2d-arm-cheer-l 0.85s ease-in-out infinite; }
.m2d-mode-success .m2d-arm-swing-right { animation: m2d-arm-cheer-r 0.85s ease-in-out infinite; }

.m2d-celebrate-stars {
  transform-box: fill-box;
  transform-origin: center;
  animation: m2d-twinkle 1.25s ease-in-out infinite;
}

@keyframes m2d-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
@keyframes m2d-arm-idle-l {
  0%, 100% { transform: rotate(-16deg); }
  50% { transform: rotate(10deg); }
}
@keyframes m2d-arm-idle-r {
  0%, 100% { transform: rotate(16deg); }
  50% { transform: rotate(-18deg); }
}
@keyframes m2d-arm-greet {
  0%, 100% { transform: rotate(-18deg); }
  35% { transform: rotate(-52deg); }
  65% { transform: rotate(-28deg); }
}
@keyframes m2d-arm-inspect {
  0%, 100% { transform: rotate(22deg); }
  50% { transform: rotate(38deg); }
}
@keyframes m2d-arm-suck-l {
  0%, 100% { transform: rotate(24deg); }
  50% { transform: rotate(48deg); }
}
@keyframes m2d-arm-suck-r {
  0%, 100% { transform: rotate(-24deg); }
  50% { transform: rotate(-48deg); }
}
@keyframes m2d-arm-cheer-l {
  0%, 100% { transform: rotate(32deg); }
  50% { transform: rotate(56deg); }
}
@keyframes m2d-arm-cheer-r {
  0%, 100% { transform: rotate(-32deg); }
  50% { transform: rotate(-56deg); }
}
@keyframes m2d-twinkle {
  0%, 100% { opacity: 0.65; transform: scale(0.92); }
  50% { opacity: 1; transform: scale(1.06); }
}

.m2d-reduced * {
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  .mascot2d-svg * {
    animation: none !important;
  }
}
</style>
