export interface Item {
  id: number;
}

export class Cart {
  addItem(item: Item): Item {
    return helper(item);
  }
}

export function helper(item: Item): Item {
  return item;
}
