import type { Attachment } from "@structsmith/domain";
import { assignAttachments } from "@structsmith/domain";
import { useMemo, useRef } from "react";
import { attachmentSignature, type BuildInput, prepareAttachmentInput } from "./graph";

export const NO_ATTACHMENTS: ReadonlyMap<string, Attachment> = new Map();

/**
 * Sides and points for relationships without manual placement on hierarchical
 * views. The search reruns only when something that moves an arrow changes: a
 * rename or a color edit leaves the previous result in place.
 */
export function useAutomaticAttachments(
  input: Pick<BuildInput, "view" | "elements" | "relationships" | "views">,
): ReadonlyMap<string, Attachment> {
  const { view, elements, relationships, views } = input;
  const prepared = useMemo(
    () => prepareAttachmentInput({ view, elements, relationships, views }),
    [view, elements, relationships, views],
  );
  const key = attachmentSignature(prepared);
  const cache = useRef<{ key: string; result: ReadonlyMap<string, Attachment> } | null>(null);
  if (!cache.current || cache.current.key !== key) {
    cache.current = {
      key,
      result: prepared ? assignAttachments(prepared) : NO_ATTACHMENTS,
    };
  }
  return cache.current.result;
}
