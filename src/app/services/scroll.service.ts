import {Injectable} from "@angular/core";
import {BehaviorSubject} from "rxjs";

@Injectable({
  providedIn: "root",
})
export class ScrollService {
  private static readonly BACK_TO_TOP_THRESHOLD = 200;
  private scrollbarRef?: HTMLElement;

  private scrolled=new BehaviorSubject(false);
  public scrolled$=this.scrolled.asObservable();

  public setScrollBarRef(ref: HTMLElement) {
    this.scrollbarRef = ref;
    ref.addEventListener("scroll", () => {
      const next=ref.scrollTop>ScrollService.BACK_TO_TOP_THRESHOLD;
      if(next!==this.scrolled.value)this.scrolled.next(next);
    }, {passive: true});
  }

  public scrollToBottom() {
    if (this.scrollbarRef) this.scrollbarRef.scrollTo({top: this.scrollbarRef.scrollHeight});
  }

  public scrollToTop() {
    this.scrollbarRef?.scrollTo({top: 0});
  }
}
