export type Annotation =
  | {
      id: string;
      type: "highlight";
      page: number;
      x: number; // 0..1 normalized
      y: number; // 0..1 normalized (top-left origin)
      w: number;
      h: number;
      color: string;
    }
  | {
      id: string;
      type: "text";
      page: number;
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number; // at scale = 1.0
    }
   | {
    id: string;
    type: "note";
    page: number;
    x: number; // 0..1 normalized
    y: number;
    w: number;
    h: number;
    color: string;
    note: string;
  }
  | {
      id: string;
      type: "draw";
      page: number;
      points: { x: number; y: number }[];
      color: string;
      lineWidth: number;
    };

 