/**
 * Makes the passkey that approves, once, during the setup. The setup puts this page beside the approval page, because a
 * passkey belongs to its address, and takes it away when the key is registered. It sends nothing: the public half is
 * copied to the setup by hand. Both show the same code. It has 128 bits, so no other key can be made to match it.
 */
const button = document.querySelector("button");
const line = document.querySelector("[role=status]");
const b64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)));

button.addEventListener("click", async () => {
  button.disabled = true;
  try {
    const made = await navigator.credentials.create({
      publicKey: {
        rp: { name: "MountAIn approvals", id: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "Approvals", displayName: "Approvals" },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      },
    });
    const key = b64(made.response.getPublicKey());
    const id = b64(made.rawId).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${key} ${id}`));
    const code = [...new Uint8Array(digest).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase().match(/.{4}/g).join(" ");
    line.textContent = `The passkey is made. Its code is ${code}. Press the button, then go back to the Terminal.`;
    const copy = Object.assign(document.createElement("button"), { type: "button", textContent: "Copy the public key" });
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(`${key} ${id}`);
      copy.textContent = "Copied";
    });
    button.replaceWith(copy);
  } catch {
    line.textContent = "The passkey was not made. You can try again.";
    button.disabled = false;
  }
});
