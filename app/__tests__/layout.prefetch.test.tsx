import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, test } from "vitest";

import RootLayout from "@/app/layout";
import { ActiveVisitors } from "@/components/active-visitors";
import { GithubStarBadge } from "@/components/github-star-badge";

function findElementByClassName(node: ReactNode, className: string): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = findElementByClassName(child, className);
      if (match) return match;
    }
    return null;
  }

  if (!isValidElement(node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  if (element.props.className === className) return element;
  return findElementByClassName(element.props.children as ReactNode, className);
}

describe("RootLayout prefetch", () => {
  test("品牌链接不自动预取首页大型 RSC", () => {
    const layout = RootLayout({ children: <div>content</div> });
    const brandLink = findElementByClassName(layout, "brand");

    expect(brandLink).not.toBeNull();
    expect(brandLink?.props.href).toBe("/");
    expect(brandLink?.props.prefetch).toBe(false);
  });

  test("标题右侧挂载 GitHub star 徽标", () => {
    const layout = RootLayout({ children: <div>content</div> });
    const brandGroup = findElementByClassName(layout, "brand-group");
    const children = Array.isArray(brandGroup?.props.children)
      ? brandGroup.props.children
      : [];
    const badge = children.find((child) => isValidElement(child) && child.type === GithubStarBadge);

    expect(brandGroup).not.toBeNull();
    expect(badge).toEqual(<GithubStarBadge />);
  });

  test("页脚挂载 ActiveVisitors 组件", () => {
    const layout = RootLayout({ children: <div>content</div> });
    const footnoteCard = findElementByClassName(layout, "site-footnote-card");
    const children = Array.isArray(footnoteCard?.props.children)
      ? footnoteCard.props.children
      : [];
    const activeVisitors = children.find(
      (child) => isValidElement(child) && child.type === ActiveVisitors
    );

    expect(footnoteCard).not.toBeNull();
    expect(activeVisitors).toEqual(<ActiveVisitors />);
  });

  test("预加载脚本仅在首页与散点页触发并吞掉未接管 rejection", () => {
    const layout = RootLayout({ children: <div>content</div> });

    const findScript = (node: ReactNode): ReactElement<{ dangerouslySetInnerHTML?: { __html: string } }> | null => {
      if (Array.isArray(node)) {
        for (const child of node) {
          const match = findScript(child);
          if (match) return match;
        }
        return null;
      }
      if (!isValidElement(node)) return null;
      const el = node as ReactElement<{ dangerouslySetInnerHTML?: { __html: string }; children?: ReactNode }>;
      if (el.type === "script") return el;
      return findScript(el.props.children);
    };

    const script = findScript(layout);
    const code = script?.props.dangerouslySetInnerHTML?.__html ?? "";
    expect(code).toContain("p==='/'||p==='/scatter'||p==='/scatter/'");
    expect(code).toContain("s.catch(function(){})");
    expect(code).toContain("d.catch(function(){})");
    expect(code).not.toContain("!location.pathname.startsWith('/admin')");
  });
});