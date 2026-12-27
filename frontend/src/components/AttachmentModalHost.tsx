// components/AttachmentModalHost.tsx — the studio's answer to a markdown link
// to a stored chat blob: preview it in place. A new tab cannot open that link —
// the serve route wants the token this page holds, and the token must not be
// written into an address.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { api } from "../api";
import type { AttachmentDeletion } from "../api/adapter";
import { authedAttachmentUrl } from "../api/http";
import { AttachmentOpenerContext, type AttachmentOpener } from "../hooks/useAttachmentOpener";
import { attachmentMimeForName } from "../lib/attachmentMime";
import type { AttachmentLink } from "../lib/attachmentLink";
import type { DocCommentTarget } from "../lib/docComments";
import { contentKindOf, isTextKind } from "../lib/contentKind";
import { DeletedFile } from "./DeletedFile";
import { MarkdownPreviewOverlay } from "./MarkdownPreviewOverlay";

const OCTET_STREAM = "application/octet-stream";

type Opened = AttachmentLink & { name: string };
type Deleted = { for: Opened; filename: string; deletion: AttachmentDeletion };

function sameTarget(a: DocCommentTarget | undefined, b: DocCommentTarget | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function previewable(mime: string, name: string): boolean {
  const kind = contentKindOf(mime, name);
  return kind === "image" || kind === "video" || kind === "html" || isTextKind(kind);
}

/** The serve route's Content-Type for the blob, without its bytes. */
async function servedMime(url: string): Promise<string> {
  const res = await fetch(authedAttachmentUrl(url), { method: "HEAD" });
  if (!res.ok) throw new Error(`http ${res.status}`);
  return (res.headers.get("content-type") ?? OCTET_STREAM).split(";")[0]!.trim().toLowerCase();
}

export function AttachmentModalHost({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<Opened | null>(null);
  // The link text is a name only when it ends in a known extension; an image
  // comment's link text is the image's alt, so the server is asked instead.
  const [reads, setReads] = useState(0);
  const [probed, setProbed] = useState<{ attachmentId: string; mime: string } | null>(null);
  const [comments, setComments] = useState<{ for: Opened; target?: DocCommentTarget } | null>(null);
  const [deleted, setDeleted] = useState<Deleted | null>(null);
  const shownRef = useRef<Opened | null>(null);
  shownRef.current = open;

  // A link says nothing about its file, and a deleted one only fails to load:
  // the server is asked which of the two it was.
  const askWhetherDeleted = useCallback((link: Opened) => {
    api
      .listAttachmentUses([link.attachmentId])
      .then(([file]) => {
        if (file?.deleted && shownRef.current === link) {
          setDeleted({ for: link, filename: file.filename, deletion: file.deleted });
        }
      })
      .catch((e) => console.warn("AttachmentModalHost: deletion lookup failed", e));
  }, []);

  const value = useMemo<AttachmentOpener>(
    () =>
      ({ docComments, ...link }) => {
        setOpen(link);
        setComments({ for: link, target: docComments });
        return (target) =>
          setComments((prev) =>
            prev === null || prev.for !== link || sameTarget(prev.target, target)
              ? prev
              : { for: link, target },
          );
      },
    [],
  );

  const nameMime = open === null ? OCTET_STREAM : attachmentMimeForName(open.name);
  const needsProbe = open !== null && !previewable(nameMime, open.name);

  useEffect(() => {
    if (open === null || !needsProbe) return;
    let alive = true;
    const { attachmentId } = open;
    setProbed(null);
    servedMime(open.url)
      .catch((e) => {
        console.warn("AttachmentModalHost: type probe failed", e);
        if (alive) askWhetherDeleted(open);
        return OCTET_STREAM;
      })
      .then((mime) => {
        if (alive) setProbed({ attachmentId, mime });
      });
    return () => {
      alive = false;
    };
  }, [open, needsProbe, askWhetherDeleted]);

  const probedMime = probed !== null && probed.attachmentId === open?.attachmentId ? probed.mime : null;
  const mime = needsProbe ? probedMime ?? undefined : nameMime;

  const gone = deleted !== null && deleted.for === open ? deleted : null;

  // A new object for the same link: everything about it is read again.
  const reopen = (link: Opened) => {
    const again = { ...link };
    setOpen(again);
    setComments((prev) => prev && { ...prev, for: again });
    setReads((n) => n + 1);
  };

  return (
    <AttachmentOpenerContext.Provider value={value}>
      {children}
      {open !== null && (
        <MarkdownPreviewOverlay
          key={`${open.attachmentId}:${reads}`}
          title={open.name}
          url={open.url}
          attachmentId={open.attachmentId}
          mime={mime}
          typePending={needsProbe && probedMime === null}
          docComments={comments?.for === open ? comments.target : undefined}
          canDelete
          onLoadFailed={() => askWhetherDeleted(open)}
          replacement={
            gone === null ? undefined : (
              <DeletedFile
                attachmentId={open.attachmentId}
                filename={gone.filename || open.name}
                deletion={gone.deletion}
                onRestored={() => reopen(open)}
              />
            )
          }
          onClose={() => setOpen(null)}
        />
      )}
    </AttachmentOpenerContext.Provider>
  );
}
