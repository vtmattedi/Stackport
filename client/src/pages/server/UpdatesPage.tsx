import { PowerSection } from "./PowerSection";
import StackportUpdates from "./StackportUpdates";

export default function UpdatesPage() {
  return (
    <>
      <StackportUpdates />
      <section id="power" className="grid min-w-0 gap-4" aria-label="Power"><PowerSection /></section>
    </>
  );
}
