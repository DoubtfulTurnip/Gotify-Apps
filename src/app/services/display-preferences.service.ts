import {Injectable, OnDestroy} from "@angular/core";
import {BehaviorSubject} from "rxjs";

export interface DisplayOptions {
  filters: boolean; priority: boolean; grouping: boolean; quickActions: boolean; privatePreviews: boolean; autoImages: boolean;
}
export type SortMode = "date" | "oldest" | "priority" | "unread";
export const SORT_KEY = "gotify-inbox-sort";
export function loadSortMode(storage:Pick<Storage,"getItem">):SortMode {
  try {
    const value=storage.getItem(SORT_KEY);
    if(value==="oldest"||value==="priority"||value==="unread")return value;
  } catch { /* default */ }
  return "date";
}
export function persistSortMode(storage:Pick<Storage,"setItem">,mode:SortMode):boolean {
  if(!["date","oldest","priority","unread"].includes(mode)) return false;
  try {storage.setItem(SORT_KEY,mode);return true;}catch{return false;}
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
  private readonly sortSubject=new BehaviorSubject<SortMode>(loadSortMode(localStorage));
  readonly sort$=this.sortSubject.asObservable();

  private readonly onStorage = (event: StorageEvent) => {
    if (event.key === DISPLAY_OPTIONS_KEY || event.key === null) this.subject.next(loadDisplayOptions(localStorage));
    if(event.key===SORT_KEY||event.key===null)this.sortSubject.next(loadSortMode(localStorage));
  };
  constructor() { window.addEventListener("storage", this.onStorage); }
  ngOnDestroy(): void { window.removeEventListener("storage", this.onStorage); this.subject.complete();this.sortSubject.complete(); }

  updateSort(mode:SortMode):boolean{
    if(!persistSortMode(localStorage,mode)) return false;
    this.sortSubject.next(mode);return true;
  }
  get value(): DisplayOptions { return this.subject.value; }

  update(key: keyof DisplayOptions, value: boolean): void {
    const next = {...this.subject.value, [key]: value === true};
    persistDisplayOptions(localStorage, next);
    this.subject.next(next);
  }
}
