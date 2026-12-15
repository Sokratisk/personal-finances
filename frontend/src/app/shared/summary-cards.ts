import { CurrencyPipe } from '@angular/common';
import { Component, computed, inject, input } from '@angular/core';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideChartCandlestick, lucideTrendingDown, lucideTrendingUp, lucideWallet } from '@ng-icons/lucide';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmSkeletonImports } from '@spartan-ng/helm/skeleton';
import { CURRENCY, monthName } from '../core/format';
import { FinanceStore } from '../core/finance.store';

/**
 * Income, expenses, stocks and the year result (incl. the carry-over).
 * `period="month"` (year view): income and expenses of the running month, and stocks as the latest
 * counted stocks value instead of the amount invested. `period="year"` (dashboard): year totals.
 */
@Component({
  selector: 'app-summary-cards',
  imports: [CurrencyPipe, NgIcon, HlmCardImports, HlmSkeletonImports],
  providers: [provideIcons({ lucideTrendingUp, lucideTrendingDown, lucideChartCandlestick, lucideWallet })],
  template: `
    <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      @for (c of cards(); track c.label) {
        <section hlmCard size="sm">
          <div hlmCardHeader>
            <p hlmCardDescription class="flex items-center gap-1.5"><ng-icon [name]="c.icon" /> {{ c.label }}</p>
            @if (store.loading() && !store.data()) {
              <hlm-skeleton class="h-8 w-28" />
            } @else {
              <p hlmCardTitle class="tabular-nums">
                <span class="text-xl font-semibold sm:text-2xl" [class]="c.class">{{ c.value | currency: currency : 'symbol' : '1.0-0' }}</span>
              </p>
              @if (c.hint) { <p class="sensitive text-xs text-muted-foreground">{{ c.hint }}</p> }
            }
          </div>
        </section>
      }
    </div>
  `,
})
export class SummaryCards {
  protected readonly store = inject(FinanceStore);
  protected readonly currency = CURRENCY;
  readonly period = input<'month' | 'year'>('year');

  protected readonly cards = computed(() => {
    const t = this.store.totals();
    const d = this.store.data();
    const y = t?.year ?? { income: 0, expenses: 0, stocks: 0, result: 0, final: 0 };
    const result = {
      label: 'Result',
      icon: 'lucideWallet',
      value: y.final,
      class: y.final < 0 ? 'text-red-400' : '',
      hint: d ? `incl. ${Math.round(d.year.opening).toLocaleString('en-IE')} from ${d.year.year - 1}` : '',
    };
    if (this.period() === 'year') {
      return [
        { label: 'Income', icon: 'lucideTrendingUp', value: y.income, class: 'text-green-500', hint: '' },
        { label: 'Expenses', icon: 'lucideTrendingDown', value: y.expenses, class: 'text-red-400', hint: '' },
        { label: 'Stocks', icon: 'lucideChartCandlestick', value: y.stocks, class: '', hint: '' },
        result,
      ];
    }
    const m = this.store.activeMonth();
    const name = monthName(m);
    const stocks = this.latestStocks();
    return [
      { label: `Income · ${name}`, icon: 'lucideTrendingUp', value: t?.income[m] ?? 0, class: 'text-green-500', hint: '' },
      { label: `Expenses · ${name}`, icon: 'lucideTrendingDown', value: t?.expenses[m] ?? 0, class: 'text-red-400', hint: '' },
      {
        label: 'Stocks value',
        icon: 'lucideChartCandlestick',
        value: stocks?.value ?? 0,
        class: '',
        hint: stocks ? `as of ${stocks.label} count` : 'no count yet',
      },
      result,
    ];
  });

  /** The most recent counted stocks value: this year's latest count, else last year's December. */
  private readonly latestStocks = computed(() => {
    const d = this.store.data();
    if (!d) return null;
    for (let m = 12; m >= 1; m--) {
      const v = d.year.counts[m]?.stocksValue;
      if (v != null) return { value: v, label: monthName(m) };
    }
    const dec = d.prevDecember?.stocksValue;
    return dec != null ? { value: dec, label: `December ${d.year.year - 1}` } : null;
  });
}
