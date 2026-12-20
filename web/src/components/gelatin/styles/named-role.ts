type NamingProps = Readonly<{
  "aria-label"?: string;
  "aria-labelledby"?: string;
}>;

export function roleWhenNamed(props: NamingProps, role: "group" | "img" | "region" = "group") {
  return props["aria-label"] === undefined && props["aria-labelledby"] === undefined
    ? undefined
    : role;
}
