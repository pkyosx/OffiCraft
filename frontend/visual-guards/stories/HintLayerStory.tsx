// CT story for the app-wide hover hint: elements with a `data-hint` in the
// places that decide where it goes and whether it shows, plus a dialog on the
// Esc stack, all under the real HintLayer.
import { useRef, useState } from "react";
import { HintLayer } from "../../src/components/HintLayer";
import { MemberChatChip } from "../../src/components/MemberChip";
import { useEscapeLayer } from "../../src/lib/useEscapeLayer";

const LONG = "這是一段很長的說明，長到要在提示的最大寬度裡折成好幾行才放得下，用來確認提示不會超出畫面。".repeat(2);

function Dialog() {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(true);
  useEscapeLayer(() => setOpen(false), ref, open);
  if (!open) return null;
  return (
    <div ref={ref} role="dialog" aria-label="對話框">
      <button data-hint="關閉對話框">關閉</button>
    </div>
  );
}

export function HintLayerStory() {
  const [copies, setCopies] = useState(0);
  return (
    <>
      <button data-hint="複製訊息" onClick={() => setCopies((n) => n + 1)}>
        copy
      </button>
      <output data-testid="copies">{copies}</output>
      <button disabled data-hint="目前沒有機器在線">
        <span>wake</span>
      </button>
      <button data-hint={LONG} style={{ position: "fixed", right: 0, top: 100 }}>
        right edge
      </button>
      <button data-hint={LONG} style={{ position: "fixed", left: 10, bottom: 0 }}>
        bottom edge
      </button>
      <button data-hint={LONG} style={{ position: "fixed", left: 200, top: -50, height: "calc(100vh + 100px)" }}>
        taller than the screen
      </button>
      <div data-testid="narrow-chip" style={{ width: 120 }}>
        <MemberChatChip name="名字長到放不下的成員 Bartholomew" avatar={null} label="傳訊息給負責人" onOpen={() => {}} nameTestId="cut-name" />
      </div>
      <div>
        <MemberChatChip name="Kyle" avatar={null} label="傳訊息給開卡人" onOpen={() => {}} nameTestId="whole-name" />
      </div>
      <div style={{ width: 80, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        <span data-hint="寫在一行裡的長標題" data-testid="cut-inline">
          寫在一行裡的長標題
        </span>
      </div>
      <div data-testid="scroller" style={{ height: 60, width: 200, overflow: "auto" }}>
        {Array.from({ length: 30 }, (_, i) => (
          <div key={i} data-hint={`第 ${i + 1} 列的說明`} style={{ height: 20 }} />
        ))}
        <button data-hint="捲動後才看得到">below the fold</button>
      </div>
      <Dialog />
      <HintLayer />
    </>
  );
}
