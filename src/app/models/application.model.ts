import {Deserializable} from "./deserializable.model";

export class Application implements Deserializable{
  public description: string;
  public id: number;
  public image: string;
  public internal: boolean;
  public name: string;
  public token: string;
  public url: string;

  public deserialize(input: any): this {
    const source = input && typeof input === "object" ? input : {};
    this.id = Number.isSafeInteger(source.id) ? source.id : 0;
    this.name = typeof source.name === "string" ? source.name : "Application";
    this.description = typeof source.description === "string" ? source.description : "";
    this.image = typeof source.image === "string" ? source.image : "";
    this.internal = source.internal === true;
    return this;
  }

  public setURL(url: string): this {
    this.url = url;
    return this;
  }
}
