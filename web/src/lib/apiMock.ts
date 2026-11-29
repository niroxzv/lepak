import type { AddressHit, SearchResponse } from "@shared/api.ts";

/** Dev-only stand-in for /api/search (loaded only when the real backend can't be reached in dev). */
const HITS: AddressHit[] = [
  { label: "Junction 8", sub: "9 Bishan Place, Singapore 579837", postal: "579837", lat: 1.3506, lon: 103.8484 },
  { label: "Nex", sub: "23 Serangoon Central, Singapore 556083", postal: "556083", lat: 1.3508, lon: 103.8722 },
  { label: "Jurong Point", sub: "1 Jurong West Central 2, Singapore 648886", postal: "648886", lat: 1.3397, lon: 103.7066 },
  { label: "Tampines Mall", sub: "4 Tampines Central 5, Singapore 529510", postal: "529510", lat: 1.3525, lon: 103.9447 },
  { label: "Plaza Singapura", sub: "68 Orchard Road, Singapore 238839", postal: "238839", lat: 1.3004, lon: 103.8452 },
  { label: "Vivocity", sub: "1 Harbourfront Walk, Singapore 098585", postal: "098585", lat: 1.2644, lon: 103.8222 },
  { label: "Changi Airport Terminal 3", sub: "65 Airport Boulevard, Singapore 819663", postal: "819663", lat: 1.3564, lon: 103.9882 },
  { label: "Northpoint City", sub: "1 Northpoint Drive, Singapore 768019", postal: "768019", lat: 1.4294, lon: 103.8352 },
  { label: "Causeway Point", sub: "1 Woodlands Square, Singapore 738099", postal: "738099", lat: 1.436, lon: 103.7861 },
  { label: "Waterway Point", sub: "83 Punggol Central, Singapore 828761", postal: "828761", lat: 1.4066, lon: 103.902 },
  { label: "Clementi Mall", sub: "3155 Commonwealth Avenue West, Singapore 129588", postal: "129588", lat: 1.3151, lon: 103.7645 },
  { label: "Blk 123 Bishan Street 12", sub: "123 Bishan Street 12, Singapore 570123", postal: "570123", lat: 1.3447, lon: 103.8514 },
];

export const mockApi = {
  async search(q: string, page: number, signal?: AbortSignal): Promise<SearchResponse> {
    await new Promise((r) => setTimeout(r, 180));
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const needle = q.trim().toLowerCase();
    const results = HITS.filter((h) => h.label.toLowerCase().includes(needle) || h.postal === needle || h.sub.toLowerCase().includes(needle)).slice(0, 10);
    return { query: needle, page, totalPages: 1, results };
  },
};
