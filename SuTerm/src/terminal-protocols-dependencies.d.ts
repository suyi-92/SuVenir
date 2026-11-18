declare module "zmodem.js" {
  interface Details {
    name: string;
    size: number;
    mtime?: Date | number;
    files_remaining?: number;
    bytes_remaining?: number;
  }
  interface Transfer {
    send(bytes: number[] | Uint8Array): void;
    end(bytes?: number[] | Uint8Array): Promise<void>;
    get_details(): Details;
  }
  interface Offer {
    get_details(): Details;
    skip(): void;
    accept(options: {
      on_input: (bytes: number[] | Uint8Array) => void;
    }): Promise<void>;
  }
  interface Session {
    type: "send" | "receive";
    on(event: "offer", callback: (offer: Offer) => void): void;
    on(event: "session_end", callback: () => void): void;
    start(): void;
    abort(): void;
    send_offer(details: Details): Promise<Transfer | undefined>;
    close(): Promise<void>;
  }
  interface Detection {
    confirm(): Session;
    deny(): void;
    is_valid(): boolean;
    get_session_role(): "send" | "receive";
  }
  class Sentry {
    constructor(options: {
      to_terminal: (bytes: number[]) => void;
      sender: (bytes: number[]) => void;
      on_detect: (detection: Detection) => void;
      on_retract: () => void;
    });
    consume(bytes: number[] | Uint8Array): void;
    get_confirmed_session(): Session | undefined;
  }
  const Zmodem: { Sentry: typeof Sentry };
  export default Zmodem;
  export type { Session, Detection, Offer };
}
