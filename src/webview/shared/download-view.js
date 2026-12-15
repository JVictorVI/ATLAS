// Atualiza somente controles de download, preservando os elementos em interação.
(function () {
  function nodeKey(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return "";
    }
    if (node.id) {
      return `id:${node.id}`;
    }
    if (node.hasAttribute("data-download-key")) {
      return `download:${node.getAttribute("data-download-key")}`;
    }
    return node.classList[0] ? `${node.tagName}:${node.classList[0]}` : "";
  }

  function meaningfulChildren(parent) {
    return Array.from(parent.childNodes).filter(
      (node) => node.nodeType !== Node.TEXT_NODE || node.textContent.trim(),
    );
  }

  function updateChildren(current, next) {
    // Formatting whitespace must not cause a focused button to be moved.
    Array.from(current.childNodes).forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) {
        node.remove();
      }
    });
    const oldChildren = Array.from(current.childNodes);
    const used = new Set();
    const children = meaningfulChildren(next).map((candidate) => {
      const key = nodeKey(candidate);
      const existing = oldChildren.find((node) =>
        !used.has(node) && node.nodeType === candidate.nodeType &&
        node.nodeName === candidate.nodeName && nodeKey(node) === key,
      );
      if (!existing) {
        return candidate.cloneNode(true);
      }
      used.add(existing);
      updateNode(existing, candidate);
      return existing;
    });
    oldChildren.forEach((node) => { if (!used.has(node)) { node.remove(); } });
    const keepCardPositions = current.classList?.contains("downloads-list");
    children.forEach((node, index) => {
      if (keepCardPositions) {
        // Background progress must not move another card's hovered/focused controls.
        if (node.parentNode !== current) { current.append(node); }
      } else if (current.childNodes[index] !== node) {
        current.insertBefore(node, current.childNodes[index] ?? null);
      }
    });
  }

  function updateNode(current, next) {
    if (current.isEqualNode(next)) {
      return;
    }
    if (current.nodeType === Node.TEXT_NODE) {
      current.nodeValue = next.nodeValue;
      return;
    }
    Array.from(current.attributes).forEach((attribute) => {
      if (!next.hasAttribute(attribute.name)) { current.removeAttribute(attribute.name); }
    });
    Array.from(next.attributes).forEach((attribute) => {
      if (current.getAttribute(attribute.name) !== attribute.value) {
        current.setAttribute(attribute.name, attribute.value);
      }
    });
    updateChildren(current, next);
  }

  function parse(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    return template.content;
  }

  window.AtlasDownloadView = {
    updateContainer(container, html) {
      if (container) { updateChildren(container, parse(html)); }
    },
    updateElement(element, html) {
      const next = parse(html).firstElementChild;
      if (element && next) { updateNode(element, next); }
    },
  };
})();
