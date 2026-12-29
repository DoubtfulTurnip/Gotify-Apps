import { TestBed } from '@angular/core/testing';

import { ScrollService } from './scroll.service';

describe('ScrollService', () => {
  let service: ScrollService;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(ScrollService);
  });

  it("exposes scroll-to-top only when scrolled without overlaying message controls",()=>{
    const ref=document.createElement("div");
    Object.defineProperty(ref,"scrollTop",{value:250,writable:true});
    const scroll=spyOn(ref,"scrollTo");
    const values:boolean[]=[];const sub=service.scrolled$.subscribe(v=>values.push(v));
    service.setScrollBarRef(ref);ref.dispatchEvent(new Event("scroll"));
    expect(values).toEqual([false,true]);
    service.scrollToTop();expect(scroll.calls.mostRecent().args[0] as any).toEqual({top:0});
    ref.scrollTop=0;ref.dispatchEvent(new Event("scroll"));expect(values).toEqual([false,true,false]);sub.unsubscribe();
  });
  it('should be created', () => {
    expect(service).toBeTruthy();
  });
});
