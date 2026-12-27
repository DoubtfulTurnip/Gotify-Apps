import {waitForAsync, ComponentFixture, TestBed} from "@angular/core/testing";
import {AppModule} from "../../app.module";
import {AddViewComponent} from "./add-view.component";

describe("AddViewComponent", () => {
  let component: AddViewComponent;
  let fixture: ComponentFixture<AddViewComponent>;
  beforeEach(waitForAsync(() => {
    TestBed.configureTestingModule({imports: [AppModule]}).compileComponents();
  }));
  beforeEach(() => {
    fixture = TestBed.createComponent(AddViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });
  it("should create", () => expect(component).toBeTruthy());
  it("requires explicit consent for unencrypted HTTP", () => {
    component.url.setValue("http://gotify.example");
    component.token.setValue("synthetic-token");
    expect(component.AnyFormControlInvalid()).toBeTrue();
    component.allowHttp = true;
    expect(component.AnyFormControlInvalid()).toBeFalse();
  });
  it("requires a successful REST test and explicit delivery mode", async () => {
    const sockets = {open:jasmine.createSpy("open").and.resolveTo(true)};
    const alerts = {info:jasmine.createSpy("info")};
    const router = {navigate:jasmine.createSpy("navigate")};
    const target = new AddViewComponent(sockets as any, {} as any, alerts as any, router as any);
    await target.finish("poll");
    expect(sockets.open).not.toHaveBeenCalled();
    target.apiReady = true;
    (target as any).connectedUrl = "https://gotify.example";
    (target as any).testedToken = "fake";
    await target.finish("live");
    expect(sockets.open).not.toHaveBeenCalled();
    await target.finish("poll");
    expect(sockets.open).toHaveBeenCalledOnceWith("https://gotify.example", "fake", "poll");
    expect(router.navigate).toHaveBeenCalled();
  });
  it("does not navigate when the background cannot save the connection", async () => {
    const sockets = {open:jasmine.createSpy("open").and.resolveTo(false)};
    const router = {navigate:jasmine.createSpy("navigate")};
    const target = new AddViewComponent(sockets as any, {} as any, {} as any, router as any);
    target.apiReady = true;
    (target as any).connectedUrl = "https://gotify.example";
    (target as any).testedToken = "synthetic-token";
    await target.finish("poll");
    expect(router.navigate).not.toHaveBeenCalled();
    expect(target.statusKind).toBe("error");
    expect(target.apiReady).toBeTrue();
  });
});