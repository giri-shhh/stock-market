export const faces={
  Classic:['#050505','#f4f1ea','#ff8a00',6,21,12],
  Swiss:['#080808','#fff','#ff3438',15,15,8],
  Midnight:['#091321','#ced4da','#67baff',8,17,9],
  Champagne:['#100d09','#ebc875','#cf641c',4,12,6],
  Technical:['#0e1012','#d7dadd','#ff8a00',5,13,7],
} as const;
export type Face=keyof typeof faces;
export const faceNames=Object.keys(faces) as Face[];
