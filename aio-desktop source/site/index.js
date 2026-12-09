async function loadFolders() {
  const container = document.getElementById("folder-list");

  try {
    const res = await fetch("./aio-list.json");
    const folders = await res.json();

    container.innerHTML = "";

    folders.forEach(folder => {
      const div = document.createElement("div");
      div.className = "folder";
      div.textContent = folder;

      div.onclick = () => {
        window.location.href = `${encodeURIComponent(folder)}/`;
      };

      container.appendChild(div);
    });

  } catch (err) {
    container.textContent = "Failed to load folders.";
    console.error(err);
  }
}

loadFolders();
