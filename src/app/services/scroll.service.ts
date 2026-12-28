import {Injectable} from "@angular/core";
import {BackToTopService} from "./back-to-top.service";

@Injectable({
  providedIn: "root",
})
export class ScrollService {
  private static readonly BACK_TO_TOP_THRESHOLD = 200;
  private scrollbarRef?: HTMLElement;

  constructor(private backToTop: BackToTopService) {
  }

  public setScrollBarRef(ref: HTMLElement) {
    this.scrollbarRef = ref;
    ref.addEventListener("scroll", () => {
      if (ref.scrollTop > ScrollService.BACK_TO_TOP_THRESHOLD) {
        this.backToTop.show();
      } else {
        this.backToTop.hide();
      }
    }, {passive: true});
  }

  public scrollToBottom() {
    if (this.scrollbarRef) this.scrollbarRef.scrollTo({top: this.scrollbarRef.scrollHeight});
  }

  public scrollToTop() {
    this.scrollbarRef?.scrollTo({top: 0});
  }
}
