export interface TextSegment {
  id: string;
  text: string;
  /** Validated format markers for transport; plain text stays available for scheduling. */
  readonly requestText?: string;
  element: Element;
  /** The exact layout range when the containing element has no box. */
  anchor?: Text;
}

export interface ProgressiveScanOptions {
  signal?: AbortSignal;
  /** Only an explicit retry widens the search to otherwise unmarked hosts. */
  fullShadowScan?: boolean;
  onSegments?: (segments: TextSegment[]) => void;
  /** Synchronous checkpoint. Roots changed by the host still await reconciliation. */
  onYield?: (changed: ReadonlySet<Element>) => void;
  onPendingRoots?: (roots: Element[]) => void;
  observeChanges?: boolean;
}
