import {Injectable, OnDestroy} from "@angular/core";
import {BehaviorSubject} from "rxjs";

export interface DisplayOptions {
  filters: boolean; priority: boolean; grouping: boolean; quickActions: boolean; privatePreviews: boolean; autoImages: boolean;
}
export const DISPLAY_OPTIONS_KEY = "gotify-display-options";

export function loadDisplayOptions(storage: Pick<Storage, "getItem">): DisplayOptions {
  let stored: unknown = {};
  try { stored = JSON.parse(storage.getItem(DISPLAY_OPTIONS_KEY) || "{}"); } catch (_) { /* defaults */ }
  const value = stored && typeof stored === "object" ? stored as Partial<DisplayOptions> : {};
  return {filters: value.filters === true, priority: value.priority === true, grouping: value.grouping === true,
    quickActions: value.quickActions === true, privatePreviews: value.privatePreviews === true, autoImages: value.autoImages === true};
}

export function persistDisplayOptions(storage: Pick<Storage, "setItem">, options: DisplayOptions): void {
  storage.setItem(DISPLAY_OPTIONS_KEY, JSON.stringify(options));
}

@Injectable({providedIn: "root"})
export class DisplayPreferencesService implements OnDestroy {
  private readonly subject = new BehaviorSubject<DisplayOptions>(loadDisplayOptions(localStorage));
  readonly changes$ = this.subject.asObservable();

  private readonly onStorage = (event: StorageEvent) => {
    if (event.key === DISPLAY_OPTIONS_KEY || event.key === null) this.subject.next(loadDisplayOptions(localStorage));
  };
  constructor() { window.addEventListener("storage", this.onStorage); }
  ngOnDestroy(): void { window.removeEventListener("storage", this.onStorage); this.subject.complete(); }

  get value(): DisplayOptions { return this.subject.value; }

  update(key: keyof DisplayOptions, value: boolean): void {
    const next = {...this.subject.value, [key]: value === true};
    persistDisplayOptions(localStorage, next);
    this.subject.next(next);
  }
}
