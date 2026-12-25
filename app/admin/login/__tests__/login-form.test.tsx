import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AdminLoginForm } from "../login-form";

describe("AdminLoginForm error normalization", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  test("登录接口返回 Zod flatten 错误对象时正常显示文本提示而不崩溃", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: {
            formErrors: [],
            fieldErrors: {
              password: ["密码长度超出限制"]
            }
          }
        })
      })
    );

    render(<AdminLoginForm />);

    fireEvent.change(screen.getByPlaceholderText("请输入后台密码"), {
      target: { value: "a".repeat(1025) }
    });
    fireEvent.click(screen.getByRole("button", { name: "登录后台" }));

    expect(await screen.findByText("密码长度超出限制")).toBeInTheDocument();
  });

  test("强制改密接口返回 Zod flatten 错误对象时正常显示文本提示而不崩溃", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ mustChangePassword: true })
        })
        .mockResolvedValueOnce({
          ok: false,
          json: async () => ({
            error: {
              formErrors: ["新密码校验失败"],
              fieldErrors: {
                newPassword: ["Too big: expected string to have <=1024 characters"]
              }
            }
          })
        })
    );

    render(<AdminLoginForm />);

    fireEvent.change(screen.getByPlaceholderText("请输入后台密码"), {
      target: { value: "change-me" }
    });
    fireEvent.click(screen.getByRole("button", { name: "登录后台" }));

    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    const longPassword = "x".repeat(1025);
    fireEvent.change(screen.getByPlaceholderText("请输入新密码（至少8位）"), {
      target: { value: longPassword }
    });
    fireEvent.change(screen.getByPlaceholderText("再次输入新密码"), {
      target: { value: longPassword }
    });
    fireEvent.click(screen.getByRole("button", { name: "保存新密码并进入后台" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("新密码校验失败");
  });
});
