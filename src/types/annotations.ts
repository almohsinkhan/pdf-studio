export type AnnotationFontFamily = "sans" | "serif" | "mono";

export interface TextAnnotation {
  id: string;
  type: "text";
  page: number;
  x: number;
  y: number;
  width?: number;
  height?: number;
  text: string;
  fontFamily: AnnotationFontFamily;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline?: boolean;
  color: string;
}

export interface ImageAnnotation {
  id: string;
  type: "image";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  dataUrl: string;
  mimeType: "image/png" | "image/jpeg";
  opacity: number;
}

export type TextAnnotationStyle = Pick<
  TextAnnotation,
  "fontFamily" | "fontSize" | "bold" | "italic" | "underline" | "color"
>;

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
  | TextAnnotation
    | ImageAnnotation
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

 