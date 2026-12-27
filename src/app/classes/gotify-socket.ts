import {DeliveryMode} from "./delivery-state";

/** Connection metadata for popup views. The background DeliveryManager is
 * the sole owner of live transport, retries and notification accounting. */
export class GotifySocket {
  private token:string;
  constructor(public url:string, public deliveryMode:DeliveryMode="live"){}
  public SetToken(token:string):this{this.token=token;return this;}
  public GetToken():string{return this.token;}
  public GetURL():string{return this.url;}
}
