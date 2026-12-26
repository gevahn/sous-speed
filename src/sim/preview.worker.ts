import { preview } from "./preview";
self.onmessage = ({ data }) => self.postMessage(preview(data));
