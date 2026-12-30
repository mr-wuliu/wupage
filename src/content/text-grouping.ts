import type { TextSegment } from "./text-segments";
import type { RenderVisibilitySnapshot } from "./visibility";
import { KATEX_SELECTOR, TEXT_FLOW_SOURCE_SELECTOR } from "./text-flow";
import { isLegacyScientificProseBlock, isScientificCitation } from "./legacy-scientific";
import { translationNodePath } from "./dom-roots";
import { isNotationScript } from "./chemical-formulas";
import { containsElementRuleBoundary } from "./element-exclusions";
import { NEXUS_COMMENT_SELECTOR } from "./nexus-content";
import { twitchMessageBody } from "./twitch-content";
import { tiktokCommentBody } from "./tiktok-content";
import {
  type RenderMode, POST_TEXT_SELECTOR, YOUTUBE_DESCRIPTION_SELECTOR, YOUTUBE_COMMENT_SELECTOR, NON_BLANK_TEXT,
  isWholeTextFlow, findGroupingBlock, isAuthoredLineTextBlock, nexusProseRoot, hasSkippedAncestor,
  hasPreservedLineBreak, getRenderMode, normalizeText
} from "./text-blocks";
import { type ReadableBlock, getReadableBlockText } from "./readable-block";
import { TRANSLATION_CLASS } from "./translation-markup";
import { shouldSkipElement } from "./text-eligibility";
import { type GroupPlacement, inlineHeadingRowEnd } from "./translation-placement";

export interface TrackedNode {
  id: string;
  node: Text;
  mode: RenderMode;
  sourceValue: string;
  /** The containing element, or the host of a root-level shadow text node. */
  sourceParent: Element;
  sourcePath: Node[];
  sourceOwner?: Element | null;
  forceRoot?: Element;
  replaced?: boolean;
  replacementValue?: string;
  commentPrefix?: string;
}

export interface TrackedGroup extends GroupPlacement {
  id: string;
  nodes: TrackedNode[];
  preserveWhitespace?: boolean;
  /** Validate layout boundaries again when a response arrives or styles change. */
  flow?: boolean;
  sourceHidden?: { hadClassAttribute: boolean };
}

interface GroupTracker {
  trackedByText: Pick<WeakMap<Text, TrackedNode>, "has">;
  trackTextNodes(node: TrackedNode): void;
  trackGroup(group: TrackedGroup): void;
  createBlockSegment(id: string, block: Element, accepted: Set<Text>, readable?: ReadableBlock): TextSegment;
}

export function groupTextSegments(
  nodes: TrackedNode[],
  fallback: TextSegment[],
  visibility: RenderVisibilitySnapshot,
  { trackedByText, trackTextNodes, trackGroup, createBlockSegment }: GroupTracker
): TextSegment[] {
  const groups = new Map<Element, TrackedNode[]>();
  const standalone = new Set(fallback.map((segment) => segment.id));
  const ruleBoundaries = new Map<Element, boolean>();

  for (const tracked of nodes) {
    if (tracked.mode === "code-comment") continue;
    const block = findGroupingBlock(tracked.node.parentElement);
    if (!block) continue;
    // Keep inline rule boundaries intact when translating or replacing text.
    if (!ruleBoundaries.has(block)) ruleBoundaries.set(block, containsElementRuleBoundary(block));
    if (ruleBoundaries.get(block)) continue;
    if (block.querySelector(`.${TRANSLATION_CLASS}`) && !block.matches(YOUTUBE_DESCRIPTION_SELECTOR)) continue;
    const group = groups.get(block) ?? [];
    group.push(tracked);
    groups.set(block, group);
  }

  const groupedSegments: TextSegment[] = [];
  for (const [block, groupNodes] of groups) {
    const tiktokComment = tiktokCommentBody(block) === block;
    const nexusProse = nexusProseRoot(block) === block;
    if (block.matches(YOUTUBE_DESCRIPTION_SELECTOR)) {
      for (const line of getYouTubeDescriptionLines(block, groupNodes, visibility, trackTextNodes)) {
        const id = line.nodes[0].id;
        trackGroup({
          id,
          nodes: line.nodes,
          block,
          mode: "block",
          insertionAfter: line.nodes.at(-1)!.node
        });
        groupedSegments.push({ id, text: line.text, element: block });
        line.nodes.forEach((tracked) => standalone.delete(tracked.id));
      }
      continue;
    }
    if (block.matches(POST_TEXT_SELECTOR)) {
      for (const paragraph of getPostParagraphGroups(block, groupNodes)) {
        const id = paragraph.nodes[0].id;
        trackGroup({
          id,
          nodes: paragraph.nodes,
          block,
          mode: "block",
          insertionBefore: paragraph.insertionBefore,
          preserveWhitespace: true
        });
        groupedSegments.push({ id, text: paragraph.text, element: block });
        paragraph.nodes.forEach((tracked) => standalone.delete(tracked.id));
      }
      continue;
    }

    const id = groupNodes[0].id;
    const sourceNodes = completeGroupedSourceNodes(block, groupNodes, visibility, trackedByText);
    const accepted = new Set(sourceNodes.map((tracked) => tracked.node));
    // A block whose text lives in one node is cheap and decides its own grouping
    // from that text, so it is read now. Multi-node blocks are the expensive ones
    // and their text is only needed once the segment reaches a batch.
    const readable = groupNodes.length < 2
      ? getReadableBlockText(block, visibility, accepted)
      : undefined;
    if (
      readable &&
      readable.text === normalizeText(groupNodes[0].node.data) &&
      !block.matches(TEXT_FLOW_SOURCE_SELECTOR) &&
      !inlineHeadingRowEnd(block) &&
      !isLegacyScientificProseBlock(block) &&
      twitchMessageBody(block) !== block &&
      !tiktokComment &&
      !nexusProse &&
      !block.matches(`summary, label, li, ${POST_TEXT_SELECTOR}, ${YOUTUBE_COMMENT_SELECTOR}`)
    ) continue;
    if (readable && !readable.text) continue;
    const authoredLines = isAuthoredLineTextBlock(block);
    const hasLineBreak = block.querySelector("br") || sourceNodes.some(({ node }) => hasPreservedLineBreak(node));
    for (const extra of sourceNodes.slice(groupNodes.length)) {
      trackTextNodes(extra);
    }
    trackGroup({
      id, nodes: sourceNodes, block, mode: nexusProse || authoredLines || hasLineBreak ? "block" : getRenderMode(block), authoredLines,
      flow: !authoredLines && !isLegacyScientificProseBlock(block) && isWholeTextFlow(block),
      preserveWhitespace: tiktokComment || block.matches(YOUTUBE_COMMENT_SELECTOR) || nexusProse && block.matches(NEXUS_COMMENT_SELECTOR)
    });
    groupedSegments.push(createBlockSegment(id, block, accepted, readable));
    groupNodes.forEach((tracked) => standalone.delete(tracked.id));
  }

  const order = new Map(nodes.map((node, index) => [node.id, index]));
  return [
    ...groupedSegments,
    ...fallback.filter((segment) => standalone.has(segment.id))
  ].sort((left, right) => order.get(left.id)! - order.get(right.id)!);
}

function completeGroupedSourceNodes(
  block: Element,
  nodes: TrackedNode[],
  visibility: RenderVisibilitySnapshot,
  trackedByText: Pick<WeakMap<Text, TrackedNode>, "has">
): TrackedNode[] {
  const complete = [...nodes];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (trackedByText.has(node) || !parent || parent.closest(KATEX_SELECTOR)) continue;
    const citation = parent.closest("a[href]");
    const script = parent.closest("sub,sup");
    // Clearing the text of a protected citation or index as ordinary prose
    // would mutate the protection source during replacement.
    if ((citation && isScientificCitation(citation)) || (script && isNotationScript(script))) continue;
    if (findGroupingBlock(parent) !== block
      || hasSkippedAncestor(parent, "code,kbd,samp,button,input,textarea,select,option,[role='button']")
      || shouldSkipElement(parent, true, visibility)) continue;
    // A separator can have no layout rectangle when its line wraps. Preserve
    // its authored space so the two adjacent words still reach the same request.
    if (NON_BLANK_TEXT.test(node.data) ? !visibility.isTextNodeVisuallyRendered(node)
      : !visibility.isElementStyleVisible(parent)) continue;
    // Short words, punctuation and whitespace can be in the complete paragraph
    // even when they were unsuitable as standalone translation requests.
    const entry: TrackedNode = {
      id: nodes[0].id, node, mode: nodes[0].mode, sourceValue: node.data, sourceParent: parent,
      sourcePath: translationNodePath(node)
    };
    complete.push(entry);
  }
  return complete;
}

interface PostParagraphGroup {
  nodes: TrackedNode[];
  text: string;
  insertionBefore?: ChildNode;
}

// Description runs contain literal newlines, with links in separate siblings.
// Track each authored line so providers cannot flatten the description and so
// translations stay beside their source rather than at the end of the host.
export function splitAuthoredLineBreakTextNodes(root: Element | ShadowRoot, selector: string, skipLinks = false): void {
  const descriptions = [
    ...(root instanceof Element && root.matches(selector) ? [root] : []),
    ...root.querySelectorAll(selector)
  ];
  for (const description of descriptions) {
    const walker = document.createTreeWalker(description, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    for (const node of nodes) {
      if (node.parentElement?.closest(`.${TRANSLATION_CLASS}`)
        || (skipLinks && node.parentElement?.closest("a"))) continue;
      const breaks = [...node.data.matchAll(/\r?\n+/g)];
      for (const match of breaks.reverse()) {
        const end = match.index! + match[0].length;
        if (end < node.length) node.splitText(end);
        if (match.index! > 0) node.splitText(match.index!);
      }
    }
  }
}

function getYouTubeDescriptionLines(
  block: Element,
  groupNodes: TrackedNode[],
  visibility: RenderVisibilitySnapshot,
  trackTextNodes: GroupTracker["trackTextNodes"]
): Array<{ nodes: TrackedNode[]; text: string }> {
  const trackedByNode = new Map(groupNodes.map((tracked) => [tracked.node, tracked]));
  const lines: Array<{ nodes: TrackedNode[]; text: string }> = [];
  let nodes: TrackedNode[] = [];
  let sourceNodes: Text[] = [];
  let parts: string[] = [];
  const finish = (): void => {
    const text = normalizeText(parts.join(""));
    if (nodes.length && text) {
      // Include punctuation and short inline fragments in replacement/restore
      // tracking even when they could not be translated on their own.
      const id = nodes[0].id;
      nodes = sourceNodes.map((node) => {
        const existing = trackedByNode.get(node);
        if (existing) return existing;
        const tracked: TrackedNode = {
          id, node, mode: "block", sourceValue: node.data, sourceParent: node.parentElement!,
          sourcePath: translationNodePath(node)
        };
        trackTextNodes(tracked);
        return tracked;
      });
      lines.push({ nodes, text });
    }
    nodes = [];
    sourceNodes = [];
    parts = [];
  };
  const visit = (parent: Element): void => {
    for (const child of parent.childNodes) {
      if (child instanceof Element) {
        if (child.matches(`.${TRANSLATION_CLASS}`)) continue;
        // Keep original URLs and video chips intact and independently clickable.
        if (child.matches("a, br")) {
          finish();
        } else if (!shouldSkipElement(child, true, visibility)) {
          visit(child);
        }
      } else if (child instanceof Text) {
        if (/\r?\n/.test(child.data)) {
          finish();
        } else if (visibility.isTextNodeVisuallyRendered(child)) {
          parts.push(child.data);
          sourceNodes.push(child);
          const tracked = trackedByNode.get(child);
          if (tracked) nodes.push(tracked);
        }
      }
    }
  };
  visit(block);
  finish();
  return lines;
}

function getPostParagraphGroups(
  block: Element,
  groupNodes: TrackedNode[]
): PostParagraphGroup[] {
  const trackedByNode = new Map(groupNodes.map((tracked) => [tracked.node, tracked]));
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const owner = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
      // Screen-reader-only text (Discord's full timestamp next to "(edited)") is not part of the post.
      if (owner?.closest(`.${TRANSLATION_CLASS}, .sr-only, [class*='hiddenVisually']`)) {
        return NodeFilter.FILTER_REJECT;
      }
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      return (node as Element).matches("br") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }
  });
  const paragraphs: PostParagraphGroup[] = [];
  let nodes: TrackedNode[] = [];
  let parts: string[] = [];
  let pendingBreaks = 0;
  let firstBreakNode: ChildNode | undefined;

  const finishParagraph = (insertionBefore?: ChildNode): void => {
    const text = parts.join("").trim();
    if (nodes.length && text) paragraphs.push({ nodes, text, insertionBefore });
    nodes = [];
    parts = [];
  };

  while (walker.nextNode()) {
    const node = walker.currentNode;
    const isBreakElement = node.nodeType === Node.ELEMENT_NODE;
    const value = isBreakElement ? "\n" : (node as Text).data;
    const lineBreakCount = isBreakElement
      ? 1
      : (value.match(/\r?\n/g) ?? []).length;

    if (lineBreakCount > 0 && !value.trim()) {
      firstBreakNode ??= node as ChildNode;
      pendingBreaks += lineBreakCount;
      continue;
    }

    const text = normalizeText(value);
    if (!text) continue;
    if (pendingBreaks >= 2 && parts.length) finishParagraph(firstBreakNode);
    else if (pendingBreaks === 1 && parts.length) parts.push("\n");
    else if (parts.length) parts.push(" ");
    pendingBreaks = 0;
    firstBreakNode = undefined;

    parts.push(text);
    const tracked = node.nodeType === Node.TEXT_NODE
      ? trackedByNode.get(node as Text)
      : undefined;
    if (tracked) nodes.push(tracked);
  }

  finishParagraph(pendingBreaks >= 2 ? firstBreakNode : undefined);
  return paragraphs;
}
