import {waitForAsync, TestBed} from "@angular/core/testing";
import {AppModule} from "./app.module";
import {AppComponent, readWindowMode} from "./app.component";

describe("AppComponent", () => {
  beforeEach(waitForAsync(() => {
    TestBed.configureTestingModule({imports: [AppModule]}).compileComponents();
  }));

  it("should create the app", () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.debugElement.componentInstance;
    expect(app).toBeTruthy();
  });

  it(`should have as title 'gotify-ext'`, () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.debugElement.componentInstance;
    expect(app.title).toEqual("gotify-ext");
  });

  it("should render title", () => {
    const fixture = TestBed.createComponent(AppComponent);
    fixture.detectChanges();
    const compiled = fixture.debugElement.nativeElement;
    expect(compiled.querySelector(".toolbar-title").textContent).toContain("Gotify");
  });

  it("reports mixed server status accurately instead of falsely announcing live", () => {
    const fixture = TestBed.createComponent(AppComponent);
    const app = fixture.componentInstance;
    const status = {"https://one.example": {state: "live", unread: [1]}, "https://two.example": {state: "permission", unread: [1, 2]}};
    expect(app.statusLabel(status)).toBe("Permission needed");
    expect(app.unreadCount(status)).toBe(3);
    app.currentURL = "https://one.example";
    expect(app.statusLabel(status)).toBe("Live");
    expect(app.unreadCount(status)).toBe(1);
  });
});

describe("Detached window mode", () => {
  it("survives route reload without affecting a fresh toolbar window", () => {
    function storage() {
      const values = new Map<string, string>();
      return {getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => {values.set(key,value);}};
    }
    const detached = storage();
    expect(readWindowMode("?popout=1", detached)).toBeTrue();
    expect(readWindowMode("", detached)).toBeTrue();
    expect(readWindowMode("", storage())).toBeFalse();
  });
});
