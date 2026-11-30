// Browser fixture for the owner-only personal avatar editor (a default slot and
// one per activity state). The panels expose the states the owner sees without
// replacing the real component: empty, successful upload, in-flight upload, API
// failure — plus one editor in a detail-panel-wide card for the grid layout.
import { useState } from "react";
import type { ReactNode } from "react";
import { AvatarEditor } from "../../src/components/AvatarEditor";
import "../../src/components/member-detail.css";
import { I18nProvider } from "../../src/i18n";
import { ASSISTANT_IMG, MEMBER_IMG, OUTSOURCE_IMG } from "./avatarKindImages";

const neverSettles = () => new Promise<void>(() => {});

function Fixture({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      style={{
        minWidth: 0,
        padding: 16,
        border: "1px solid var(--color-border)",
        borderRadius: "var(--radius-card)",
        background: "var(--color-card)",
      }}
    >
      <h2
        style={{
          margin: "0 0 12px",
          color: "var(--color-text-strong)",
          fontSize: 14,
          textAlign: "center",
        }}
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

function SuccessEditor() {
  const [src, setSrc] = useState<string>();
  return (
    <AvatarEditor
      kind="staff"
      src={src}
      onUpload={async () => setSrc(MEMBER_IMG)}
      onRemove={async () => setSrc(undefined)}
    />
  );
}

/** The editor at the width it gets in a detail panel card. */
export function AvatarEditorGridStory() {
  return (
    <I18nProvider>
      <div className="mp-card" data-testid="avatar-editor-card" style={{ maxWidth: 560, margin: 16 }}>
        <div className="mp-card__title">頭像</div>
        <AvatarEditor
          kind="staff"
          src={MEMBER_IMG}
          stateSrcs={{ waiting: OUTSOURCE_IMG, busy: ASSISTANT_IMG }}
          onUpload={async () => {}}
          onRemove={async () => {}}
        />
      </div>
    </I18nProvider>
  );
}

export function AvatarEditorStory() {
  return (
    <I18nProvider>
      <main
        data-testid="avatar-editor-matrix"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
          gap: 12,
          width: "100%",
          maxWidth: 920,
          margin: "0 auto",
          padding: 16,
        }}
      >
        <Fixture title="空白 / 上傳成功">
          <div data-testid="success-editor">
            <SuccessEditor />
          </div>
        </Fixture>
        <Fixture title="已有個人頭像">
          <div data-testid="existing-editor">
            <AvatarEditor
              kind="outsource"
              src={OUTSOURCE_IMG}
              onUpload={async () => {}}
              onRemove={async () => {}}
            />
          </div>
        </Fixture>
        <Fixture title="上傳處理中">
          <div data-testid="loading-editor">
            <AvatarEditor
              kind="staff"
              onUpload={neverSettles}
              onRemove={async () => {}}
            />
          </div>
        </Fixture>
        <Fixture title="儲存失敗">
          <div data-testid="error-editor">
            <AvatarEditor
              kind="staff"
              onUpload={async () => {
                throw new Error("fixture failure");
              }}
              onRemove={async () => {}}
            />
          </div>
        </Fixture>
      </main>
    </I18nProvider>
  );
}
