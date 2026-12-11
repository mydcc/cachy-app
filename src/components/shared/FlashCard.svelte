<!--
  Copyright (C) 2026 MYDCT

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published by
  the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program.  If not, see <https://www.gnu.org/licenses/>.
-->

<script lang="ts">
  import { quizState } from "../../stores/quiz.svelte";
  import { fade, scale } from "svelte/transition";
  import { quintOut } from "svelte/easing";
  import { burn } from "../../actions/burn";
  import { settingsState } from "../../stores/settings.svelte";
  import { marketState } from "../../stores/market.svelte";
  import { tradeState } from "../../stores/trade.svelte";
  import { normalizeSymbol } from "../../utils/symbolUtils";
  import { markdown } from "../../actions/markdown";
  import { _ } from "../../locales/i18n";

  let isFlipped = $state(false);

  // Derived market color based on active symbol
  let marketColor = $derived.by(() => {
    const symbol = tradeState.symbol;
    if (!symbol) return "var(--accent-color)";

    // marketState.data is always keyed by the canonical (Bitunix-style)
    // symbol regardless of active provider - see MarketOverview.svelte for
    // the same fix and why normalizing by provider here would miss Bitget.
    const key = normalizeSymbol(symbol, "bitunix");
    const data = marketState.data[key];

    if (!data || !data.priceChangePercent) return "var(--accent-color)";

    return data.priceChangePercent.gte(0)
      ? "var(--success-color)"
      : "var(--danger-color)";
  });

  // Reset flip when active question changes (new card)
  $effect(() => {
    if (quizState.activeQuestion) {
      isFlipped = false;
    }
  });

  function handleFlip() {
    isFlipped = !isFlipped;
  }

  function handleKnown() {
    quizState.markKnown();
  }

  function handleUnknown() {
    quizState.markUnknown();
  }
</script>

{#if quizState.isQuizActive && quizState.activeQuestion}
  <!-- Backdrop -->
  <div
    class="fixed inset-0 z-[var(--z-modal)] flex flex-col items-center justify-center bg-black/60 backdrop-blur-sm p-4 gap-4"
    transition:fade={{ duration: 200 }}
    onclick={() => quizState.closeQuiz()}
    role="button"
    tabindex="0"
    onkeydown={(e) => e.key === "Escape" && quizState.closeQuiz()}
  >
    <!-- Category Switcher Pills -->
    <div
      class="flex items-center gap-1.5 p-1 bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-xl shadow-lg glass-panel z-10"
      role="toolbar"
    >
      <button
        type="button"
        class="px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all duration-200 {quizState.activeCategory === 'trading' ? 'bg-[var(--btn-accent-bg)] text-[var(--btn-accent-text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        onclick={(e) => {
          e.stopPropagation();
          if (quizState.activeCategory !== 'trading') {
            quizState.setCategory('trading');
            quizState.startQuiz();
          }
        }}
      >
        {$_("quiz.categoryTrading")}
      </button>
      <button
        type="button"
        class="px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all duration-200 {quizState.activeCategory === 'tech' ? 'bg-[var(--btn-accent-bg)] text-[var(--btn-accent-text)] shadow-sm' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'}"
        onclick={(e) => {
          e.stopPropagation();
          if (quizState.activeCategory !== 'tech') {
            quizState.setCategory('tech');
            quizState.startQuiz();
          }
        }}
      >
        {$_("quiz.categoryTech")}
      </button>
    </div>

    <!-- Card Container -->
    <div class="relative w-full max-w-md aspect-[4/3]">
      <!-- Close Button -->
      <button
        type="button"
        class="absolute -top-14 right-0 md:-right-14 md:top-0 z-20 w-12 h-12 flex items-center justify-center rounded-full text-3xl leading-none text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] border border-transparent hover:border-[var(--border-color)] transition-all shadow-none hover:shadow-lg glass-panel"
        onclick={(e) => {
          e.stopPropagation();
          quizState.closeQuiz();
        }}
        aria-label={$_("common.close")}
        title={$_("common.close")}
      >
        {$_("common.remove")}
      </button>

      <div
        class="relative w-full h-full perspective-1000 cursor-pointer group"
        onclick={(e) => {
          e.stopPropagation();
          if (!isFlipped) handleFlip();
        }}
        transition:scale={{ duration: 300, easing: quintOut, start: 0.8 }}
        role="button"
        tabindex="0"
        onkeydown={(e) => e.key === "Enter" && handleFlip()}
      >
        <!-- Card Inner -->
        <div
          class="relative w-full h-full duration-500 preserve-3d transition-transform {isFlipped
            ? 'rotate-y-180'
            : ''}"
        >
        <!-- Front -->
        <div
          use:burn={settingsState.enableBurningBorders &&
          settingsState.burnFlashCards
            ? { intensity: 1.2, layer: "modals" }
            : undefined}
          class="absolute inset-0 backface-hidden flex flex-col items-center justify-center p-8 text-center bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-2xl shadow-2xl glass-panel"
        >
          <div
            class="text-[var(--text-secondary)] text-sm uppercase tracking-widest font-bold mb-4"
          >
            {$_("quiz.question")}
          </div>
          <!-- svelte-ignore a11y_missing_content -->
          <h3
            class="text-xl md:text-2xl font-bold text-[var(--text-primary)] leading-relaxed select-none prose prose-invert max-w-none"
            use:markdown={quizState.activeQuestion.question}
          ></h3>
          <div
            class="absolute bottom-6 text-xs text-[var(--text-tertiary)] animate-pulse select-none"
          >
            {$_("quiz.clickToReveal")}
          </div>
        </div>

        <!-- Back -->
        <div
          use:burn={settingsState.enableBurningBorders &&
          settingsState.burnFlashCards
            ? { color: marketColor, intensity: 1.2, layer: "modals" }
            : undefined}
          class="absolute inset-0 backface-hidden rotate-y-180 flex flex-col items-center justify-center p-8 text-center bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-2xl shadow-2xl glass-panel"
        >
          <div class="flex-1 flex flex-col items-center justify-center w-full">
            <div
              class="text-[var(--text-secondary)] text-sm uppercase tracking-widest font-bold mb-2"
            >
              {$_("quiz.answer")}
            </div>
            <div
              class="text-lg text-[var(--text-primary)] leading-relaxed overflow-y-auto max-h-[60%] w-full scrollbar-hide prose prose-invert max-w-none"
              use:markdown={quizState.activeQuestion.answer}
            ></div>
          </div>

          <div class="flex gap-4 w-full mt-4 shrink-0">
            <button
              class="flex-1 py-3 px-4 rounded-xl font-bold text-[var(--btn-danger-text)] bg-[var(--btn-danger-bg)] hover:bg-[var(--btn-danger-hover-bg)] transition-colors shadow-lg hover:shadow-[var(--btn-danger-bg)]/20 active:scale-95 transform duration-100"
              onclick={(e) => {
                e.stopPropagation();
                handleUnknown();
              }}
            >
              {$_("quiz.practice")}
            </button>
            <button
              class="flex-1 py-3 px-4 rounded-xl font-bold text-[var(--btn-success-text)] bg-[var(--btn-success-bg)] hover:bg-[var(--btn-success-hover-bg)] transition-colors shadow-lg hover:shadow-[var(--btn-success-bg)]/20 active:scale-95 transform duration-100"
              onclick={(e) => {
                e.stopPropagation();
                handleKnown();
              }}
            >
              {$_("quiz.known")}
            </button>
          </div>
        </div>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  .perspective-1000 {
    perspective: 1000px;
  }
  .preserve-3d {
    transform-style: preserve-3d;
  }
  .backface-hidden {
    backface-visibility: hidden;
  }
  .rotate-y-180 {
    transform: rotateY(180deg);
  }
</style>
