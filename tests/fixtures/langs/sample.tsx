export function View(props: { id: number }) {
  return <div>{render(props.id)}</div>;
}

function render(id: number) {
  return id;
}
