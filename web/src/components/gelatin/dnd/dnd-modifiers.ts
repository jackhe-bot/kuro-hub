import { type DndPoint, type DndRect, fromDomRect } from "./dnd-geometry";

export type ModifierArgs = Readonly<{
  delta: DndPoint;
  activeRect: DndRect;
  origin: DndPoint | null;
  containerRect: DndRect | null;
  windowRect: DndRect;
  scrollerRect: DndRect | null;
}>;

export type DndModifier = (args: ModifierArgs) => DndPoint;

function insideRect(delta: DndPoint, rect: DndRect, bounds: DndRect): DndPoint {
  let { x, y } = delta;
  if (rect.top + y <= bounds.top) {
    y = bounds.top - rect.top;
  } else if (rect.bottom + y >= bounds.bottom) {
    y = bounds.bottom - rect.bottom;
  }
  if (rect.left + x <= bounds.left) {
    x = bounds.left - rect.left;
  } else if (rect.right + x >= bounds.right) {
    x = bounds.right - rect.right;
  }
  return { x, y };
}

export const restrictToVerticalAxis: DndModifier = ({ delta }) => {
  return { x: 0, y: delta.y };
};

export const restrictToHorizontalAxis: DndModifier = ({ delta }) => {
  return { x: delta.x, y: 0 };
};

export const restrictToParentElement: DndModifier = ({ delta, activeRect, containerRect }) => {
  return containerRect === null ? delta : insideRect(delta, activeRect, containerRect);
};

export const restrictToWindowEdges: DndModifier = ({ delta, activeRect, windowRect }) => {
  return insideRect(delta, activeRect, windowRect);
};

export const restrictToFirstScrollableAncestor: DndModifier = ({
  delta,
  activeRect,
  scrollerRect,
}) => {
  return scrollerRect === null ? delta : insideRect(delta, activeRect, scrollerRect);
};

export function restrictToElement(element: () => Element | null): DndModifier {
  return ({ delta, activeRect }) => {
    const el = element();
    if (el === null) {
      return delta;
    }
    return insideRect(delta, activeRect, fromDomRect(el.getBoundingClientRect()));
  };
}

export const snapCenterToCursor: DndModifier = ({ delta, activeRect, origin }) => {
  if (origin === null) {
    return delta;
  }
  return {
    x: delta.x + origin.x - activeRect.left - activeRect.width / 2,
    y: delta.y + origin.y - activeRect.top - activeRect.height / 2,
  };
};

export function createSnapModifier(size: number): DndModifier {
  return ({ delta }) => {
    return { x: Math.ceil(delta.x / size) * size, y: Math.ceil(delta.y / size) * size };
  };
}

export function applyModifiers(modifiers: readonly DndModifier[], args: ModifierArgs) {
  let { delta } = args;
  for (const modifier of modifiers) {
    const moved = delta;
    delta = modifier({
      delta: moved,
      activeRect: args.activeRect,
      origin: args.origin,
      containerRect: args.containerRect,
      get windowRect() {
        return args.windowRect;
      },
      get scrollerRect() {
        return args.scrollerRect;
      },
    });
  }
  return delta;
}
