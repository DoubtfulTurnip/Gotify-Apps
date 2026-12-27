import {waitForAsync, TestBed} from "@angular/core/testing";
import {AppModule} from "./app.module";
import {AppComponent} from "./app.component";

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
