import { CurrencyPipe } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInputImports } from '@spartan-ng/helm/input';
import { HlmLabelImports } from '@spartan-ng/helm/label';
import { HlmNativeSelectImports } from '@spartan-ng/helm/native-select';
import { ApiService } from '../core/api.service';
import { FinanceStore, errorMessage } from '../core/finance.store';
import { CURRENCY, MONTH_NAMES, formatMoney, monthName } from '../core/format';
import { round2 } from '../core/ledger';
import type { Entry } from '../core/models';

let editorCount = 0;

/**
 * Add or edit one amount. With `categoryId` set the category is fixed (used inside a cell);
 * otherwise the user picks it. Amounts can be negative (refunds, split bills).
 */
@Component({
  selector: 'app-entry-editor',
  imports: [CurrencyPipe, FormsModule, HlmButtonImports, HlmFieldImports, HlmInputImports, HlmLabelImports, HlmNativeSelectImports],
  template: `
    <form #f="ngForm" [id]="formId" (ngSubmit)="save()" class="grid gap-3">
      <!-- Order: month → amount → category (month first so the phone keyboard doesn't pop up on open) -->
      <div hlmField>
        <label hlmLabel for="ee-month">Month</label>
        <hlm-native-select selectId="ee-month" name="month" class="w-full" [ngModel]="'' + month()" (ngModelChange)="month.set(+$event)">
          @for (name of monthNames; track $index) {
            <option hlmNativeSelectOption [value]="'' + ($index + 1)">{{ name }}</option>
          }
        </hlm-native-select>
      </div>

      <div hlmField>
        <label hlmLabel for="ee-amount">Amount (€)</label>
        <input hlmInput #amountInput id="ee-amount" name="amount" type="text" inputmode="decimal" required
               pattern="-?[0-9]+([.][0-9]{1,2})?" [ngModel]="amount()" (ngModelChange)="setAmount($event, amountInput)"
               placeholder="0.00" autocomplete="off" />
      </div>

      @if (!categoryId() && favorites().length) {
        <div class="grid gap-1.5" role="group" aria-label="Favourites">
          <span class="text-sm font-medium">Favourites</span>
          <div class="flex flex-wrap gap-1.5">
            @for (f of favorites(); track f.key) {
              <button type="button" class="inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm transition-colors"
                      [class]="isPicked(f) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'"
                      [attr.aria-pressed]="isPicked(f)" (click)="pickFavorite(f)">
                @if (f.itemId) { <span aria-hidden="true">✈</span> }{{ f.label }}
              </button>
            }
          </div>
        </div>
      }

      @if (!categoryId()) {
        <div hlmField>
          <label hlmLabel for="ee-cat">Category</label>
          <hlm-native-select selectId="ee-cat" name="category" class="w-full" required [(ngModel)]="pickedCategory">
            <option hlmNativeSelectOption value="" disabled>Choose…</option>
            @for (k of kinds; track k.kind) {
              <optgroup hlmNativeSelectOptGroup [label]="k.label">
                @for (c of categoriesOf(k.kind); track c.id) {
                  <option hlmNativeSelectOption [value]="c.id">{{ c.name }}</option>
                }
              </optgroup>
            }
          </hlm-native-select>
        </div>
      }

      @if (monthSoFar(); as s) {
        <p class="-mt-1 text-xs text-muted-foreground">
          {{ s.name }} in {{ s.month }} so far:
          <span class="tabular-nums">{{ s.total | currency: currency : 'symbol' : '1.0-2' }}</span>
          @if (s.after !== null) {
            → <span class="tabular-nums">{{ s.after | currency: currency : 'symbol' : '1.0-2' }}</span> with this
          }
        </p>
      }

      @if (itemsForCategory().length) {
        <div hlmField>
          <label hlmLabel for="ee-item">Item</label>
          <hlm-native-select selectId="ee-item" name="item" class="w-full" [(ngModel)]="itemId">
            <option hlmNativeSelectOption value="">— none —</option>
            @for (i of itemsForCategory(); track i.id) {
              <option hlmNativeSelectOption [value]="i.id">{{ i.name }}</option>
            }
          </hlm-native-select>
        </div>
      }

      <div hlmField>
        <label hlmLabel for="ee-note">Note <span class="text-muted-foreground">(optional)</span></label>
        <input hlmInput id="ee-note" name="note" [(ngModel)]="note" maxlength="200" placeholder="e.g. Supermarket" autocomplete="off" />
      </div>

      <!-- The submit button lives in the dialog header (<app-dialog-header [formId]="editor.formId">). -->
      @if (entry()) {
        <button hlmBtn type="button" variant="outline" size="sm" class="justify-self-start" (click)="cancelled.emit()">Cancel editing</button>
      }
    </form>
  `,
})
export class EntryEditor {
  private readonly api = inject(ApiService);
  protected readonly store = inject(FinanceStore);

  /** Fixed category (cell mode). */
  readonly categoryId = input<string | null>(null);
  readonly initialMonth = input.required<number>();
  /** Entry being edited (null = add). */
  readonly entry = input<Entry | null>(null);
  /** Preselect an item, e.g. when adding from a trip. */
  readonly initialItemId = input<string | null>(null);
  readonly saved = output<void>();
  readonly cancelled = output<void>();

  protected readonly monthNames = MONTH_NAMES;
  protected readonly currency = CURRENCY;
  protected readonly kinds = [
    { kind: 'expense', label: 'Expenses' },
    { kind: 'income', label: 'Income' },
    { kind: 'stocks', label: 'Stocks' },
  ] as const;
  readonly saving = signal(false);
  /** Lets a dialog header button submit this form from outside it. */
  readonly formId = `entry-form-${++editorCount}`;
  readonly submitLabel = computed(() => (this.entry() ? 'Save' : 'Add'));

  // Signals (not plain fields): they're filled from effects, and only signal writes re-render in zoneless Angular.
  protected readonly amount = signal('');
  protected readonly month = signal(new Date().getMonth() + 1);
  protected readonly note = signal('');
  protected readonly itemId = signal('');
  protected readonly pickedCategory = signal('');

  private readonly category = computed(() => this.categoryId() ?? this.pickedCategory());
  protected readonly itemsForCategory = computed(() => this.store.items().filter((i) => i.categoryId === this.category()));

  /** When adding: the chosen category's total for the chosen month, and what it becomes with this amount. */
  protected readonly monthSoFar = computed(() => {
    const id = this.category();
    if (this.entry() || !id) return null;
    const cat = this.store.categories().find((c) => c.id === id);
    if (!cat) return null;
    const m = this.month();
    const total = round2(this.store.totals()?.byCategory.get(id)?.[m] ?? 0);
    const n = Number(this.amount());
    return { name: cat.name, month: monthName(m), total, after: this.amount() && Number.isFinite(n) && n ? round2(total + n) : null };
  });

  /** Starred categories and items (trips) of the open year, as quick-pick chips. */
  protected readonly favorites = computed(() => {
    const favCats = this.store.favoriteCategories();
    const favItems = this.store.favoriteItems();
    const cats = this.store.activeCategories().filter((c) => favCats.has(c.id));
    const active = new Set(this.store.activeCategories().map((c) => c.id));
    const items = this.store.items().filter((i) => favItems.has(i.id) && active.has(i.categoryId));
    return [
      ...items.map((i) => ({ key: `i:${i.id}`, label: i.name, categoryId: i.categoryId, itemId: i.id as string | undefined })),
      ...cats.map((c) => ({ key: `c:${c.id}`, label: c.name, categoryId: c.id, itemId: undefined as string | undefined })),
    ];
  });
  /** Item to select once the category switch has refreshed the item list (see the effect below). */
  private readonly preferredItem = signal<string | null>(null);

  protected isPicked(f: { categoryId: string; itemId?: string }) {
    if (f.itemId) return this.itemId() === f.itemId;
    // A category chip is "on" unless one of the trip chips is the current pick.
    return this.pickedCategory() === f.categoryId && !this.favorites().some((x) => x.itemId && x.itemId === this.itemId());
  }

  protected pickFavorite(f: { categoryId: string; itemId?: string }) {
    this.preferredItem.set(f.itemId ?? null);
    this.pickedCategory.set(f.categoryId);
    if (f.itemId) this.itemId.set(f.itemId);
    else this.itemId.set(''); // the category switch may then preselect an ongoing trip
  }

  constructor() {
    // (Re)fill the form when the edited entry or month changes.
    effect(() => {
      const e = this.entry();
      this.month.set(this.initialMonth());
      this.amount.set(e ? String(e.amount) : '');
      this.note.set(e?.note ?? '');
      this.itemId.set(e?.itemId ?? this.initialItemId() ?? '');
    });

    // Adding to a category that has an item in this month (an ongoing trip)? Preselect the newest one.
    effect(() => {
      const items = this.itemsForCategory();
      if (this.entry() || this.initialItemId()) return;
      // A trip chip was tapped: keep that trip instead of guessing the ongoing one.
      const preferred = untracked(() => this.preferredItem());
      if (preferred && items.some((i) => i.id === preferred)) {
        this.itemId.set(preferred);
        this.preferredItem.set(null);
        return;
      }
      const month = untracked(() => this.month());
      this.itemId.set([...items].reverse().find((i) => i.month === month)?.id ?? '');
    });
  }

  /** Keep only a number: digits, one "." (a "," is turned into "."), max 2 decimals, optional leading "-" (refunds). */
  protected setAmount(raw: string, el: HTMLInputElement) {
    let v = (raw ?? '').replace(',', '.').replace(/[^0-9.-]/g, '');
    const negative = v.startsWith('-');
    v = v.replace(/-/g, '');
    const [int, ...rest] = v.split('.');
    v = rest.length ? `${int}.${rest.join('').slice(0, 2)}` : int!;
    if (negative) v = '-' + v;
    this.amount.set(v);
    if (el.value !== v) el.value = v; // reflect the cleaned value immediately
  }

  protected categoriesOf(kind: string) {
    return this.store.activeCategories().filter((c) => c.kind === kind);
  }

  protected async save() {
    const categoryId = this.category();
    const amount = Number(this.amount());
    if (!Number.isFinite(amount) || !amount) {
      toast.error('Enter an amount');
      return;
    }
    if (!categoryId) {
      toast.error('Choose a category');
      return;
    }
    this.saving.set(true);
    try {
      const y = this.store.y;
      const e = this.entry();
      const body = { categoryId, amount, note: this.note().trim() || undefined };
      if (e) {
        const res = await this.api.updateEntry(y, this.initialMonth(), e.id, {
          ...body,
          note: this.note().trim(),
          itemId: this.itemId() || null,
          month: this.month(),
        });
        this.store.applyMonths(res);
      } else {
        this.store.applyMonths(await this.api.addEntry(y, this.month(), { ...body, itemId: this.itemId() || undefined }));
        this.amount.set('');
        this.note.set('');
      }
      this.confirmSaved(categoryId, this.month(), amount, !!e);
      this.saved.emit();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      this.saving.set(false);
    }
  }

  /** Success toast with the category's new total for that month (blurred in privacy mode). */
  private confirmSaved(categoryId: string, month: number, amount: number, edited: boolean) {
    const name = this.store.categories().find((c) => c.id === categoryId)?.name ?? 'Amount';
    const total = round2(this.store.totals()?.byCategory.get(categoryId)?.[month] ?? 0);
    toast.success(edited ? `${name} updated` : `Added ${formatMoney(amount)} to ${name}`, {
      description: `${name} in ${monthName(month)}: ${formatMoney(total)}`,
      class: 'sensitive',
    });
  }
}
