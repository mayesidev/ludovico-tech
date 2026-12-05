import { Buffer as NodeBuffer } from "node:buffer";

// Workers' ambient Buffer declaration widens the Node export to any.
export const Buffer = NodeBuffer as BufferConstructor;
