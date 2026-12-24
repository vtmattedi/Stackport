import { PowerSection } from "./PowerSection";
import StackportUpdates from "./StackportUpdates";

export default function UpdatesPage() {
  return <div className="grid min-w-0 gap-4"><StackportUpdates /><div id="power"><PowerSection /></div></div>;
}
