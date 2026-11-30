(() => {
  "use strict";

  const apiRoot = "/api";
  const speechSupported = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function safeWebsiteUrl(value) {
    if (!value) return null;
    try {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }

  function formatPhone(value) {
    const digits = String(value || "").replace(/\D/g, "");
    if (digits.length === 10) {
      return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
    }
    if (digits.length === 11 && digits.startsWith("1")) {
      return `1-${digits.slice(1, 4)}-${digits.slice(4, 7)}-${digits.slice(7)}`;
    }
    return String(value || "");
  }

  function phoneHref(value) {
    const normalized = String(value || "").replace(/[^\d+]/g, "");
    return normalized ? normalized : null;
  }

  function formatDate(value) {
    if (!value) return "Not provided";
    const date = new Date(`${value}T12:00:00Z`);
    if (Number.isNaN(date.valueOf())) return String(value);
    return new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC"
    }).format(date);
  }

  function locationLabel(location) {
    return [location?.city, location?.region, location?.country].filter(Boolean).join(", ");
  }

  async function api(path, { signal } = {}) {
    const response = await fetch(`${apiRoot}${path}`, {
      headers: { Accept: "application/json" },
      signal
    });
    let body = {};
    try {
      body = await response.json();
    } catch {
      body = {};
    }
    if (!response.ok) {
      throw new Error(body.error || "The directory could not complete this request.");
    }
    return body;
  }

  function contactActionLinks(business, { includeLabels = false } = {}) {
    const links = [];
    const contact = business.contact || {};
    const name = business.name || "this business";
    const phone = phoneHref(contact.phone);
    const text = phoneHref(contact.text);
    const website = safeWebsiteUrl(contact.website);

    if (phone) {
      links.push(`<a class="btn btn-primary" href="tel:${escapeHtml(phone)}" aria-label="Call ${escapeHtml(name)}">${includeLabels ? `Call: ${escapeHtml(formatPhone(contact.phone))}` : "Call"}</a>`);
    }
    if (text) {
      links.push(`<a class="btn" href="sms:${escapeHtml(text)}" aria-label="Text ${escapeHtml(name)}">${includeLabels ? `Text: ${escapeHtml(formatPhone(contact.text))}` : "Text"}</a>`);
    }
    if (contact.email) {
      links.push(`<a class="btn" href="mailto:${escapeHtml(contact.email)}" aria-label="Email ${escapeHtml(name)}">${includeLabels ? `Email: ${escapeHtml(contact.email)}` : "Email"}</a>`);
    }
    if (website) {
      links.push(`<a class="btn" href="${escapeHtml(website)}" aria-label="Visit the ${escapeHtml(name)} website">${includeLabels ? "Visit website" : "Website"}</a>`);
    }
    return links.join("");
  }

  function statusMessage(node, message, isError = false) {
    if (!node) return;
    node.textContent = message;
    node.classList.toggle("error-text", isError);
  }

  let activeAudio = null;
  let activeUtterance = null;
  let playbackToken = 0;
  let speechStartTimer = null;

  function cancelPlayback({ resetAudio = true } = {}) {
    playbackToken += 1;
    if (activeAudio) {
      activeAudio.onplaying = null;
      activeAudio.onended = null;
      activeAudio.onpause = null;
      activeAudio.onerror = null;
      activeAudio.pause();
      if (resetAudio) activeAudio.currentTime = 0;
      activeAudio = null;
    }
    clearTimeout(speechStartTimer);
    speechStartTimer = null;
    if (activeUtterance) {
      activeUtterance.onstart = null;
      activeUtterance.onend = null;
      activeUtterance.onerror = null;
      activeUtterance = null;
      window.speechSynthesis.cancel();
    }
  }

  function descriptionAudioUrl(business) {
    const audio = business.descriptionAudio;
    const url = typeof audio === "string" ? audio
      : audio?.text === business.description ? audio.url : null;
    return typeof url === "string" && /^\/audio\/[a-z0-9-]+\.mp3$/.test(url) ? url : null;
  }

  function descriptionAudioPlayer(business, id, { linkOnly = false } = {}) {
    const url = descriptionAudioUrl(business);
    if (!url) return "";
    return `<div class="description-audio-panel">
      ${linkOnly ? "" : `<audio id="${id}" preload="none" src="${escapeHtml(url)}" aria-label="Audio description for ${escapeHtml(business.name)}"></audio>`}
      <p><a href="${escapeHtml(url)}">Open description audio for ${escapeHtml(business.name)}</a></p>
    </div>`;
  }

  function speechChunks(text) {
    // Short utterances keep long descriptions from stalling on mobile devices.
    const words = String(text || "").trim().split(/\s+/);
    const chunks = [];
    let chunk = "";
    for (const word of words) {
      if (chunk && chunk.length + word.length + 1 > 220) {
        chunks.push(chunk);
        chunk = "";
      }
      chunk += (chunk ? " " : "") + word;
    }
    if (chunk) chunks.push(chunk);
    return chunks;
  }

  function requestMixableAudio() {
    // Ask supporting browsers to mix page audio with other device audio.
    // The operating system, not the website, controls VoiceOver speech and ducking.
    try {
      if (navigator.audioSession) navigator.audioSession.type = "ambient";
    } catch { /* Audio Session API is optional. */ }
  }

  function startSpeech(text, label, statusNode, options = {}) {
    cancelPlayback();
    const token = playbackToken;
    const finish = (message = "", isError = false, resetAudio = true) => {
      if (token !== playbackToken) return;
      cancelPlayback({ resetAudio });
      statusMessage(statusNode, message, isError);
      options.onFinish?.();
    };
    if (options.audioElement) {
      const audio = options.audioElement;
      activeAudio = audio;
      if (options.mixable) {
        requestMixableAudio();
        audio.volume = 0.65;
      }
      if (!options.resumeAudio || audio.ended) audio.currentTime = 0;
      audio.onplaying = () => {
        if (token !== playbackToken) return;
        statusMessage(statusNode, `Playing description for ${label}.`);
      };
      audio.onended = () => finish("Description complete.");
      audio.onpause = () => {
        if (audio.paused && !audio.ended) finish(options.resumeAudio ? "Description paused." : "Description stopped.", false, !options.resumeAudio);
      };
      audio.onerror = () => finish("The audio could not load. Use the Open description audio link to listen.", true);
      statusMessage(statusNode, `Loading audio for ${label}.`);
      try {
        const playing = audio.play();
        playing.catch(() => finish("Playback did not start. Select Play again or use the Open description audio link.", true));
      } catch {
        finish("Playback did not start. Use the Open description audio link.", true);
      }
      return;
    }
    if (!speechSupported) {
      finish("Spoken playback is not supported by this browser.", true);
      return;
    }
    const chunks = speechChunks(text);
    if (!chunks.length) {
      finish("No description is available for this listing.", true);
      return;
    }
    if (options.mixable) requestMixableAudio();
    const synth = window.speechSynthesis;
    let voices = [];
    try { voices = synth.getVoices(); } catch { /* Use the device default. */ }
    const english = voices.filter((voice) => /^en(?:[-_]|$)/i.test(voice.lang));
    const voice = english.find((item) => item.default && item.localService)
      || english.find((item) => item.localService && /^en[-_]US$/i.test(item.lang))
      || english.find((item) => item.localService)
      || english.find((item) => item.default);
    let index = 0;
    const speakNext = () => {
      if (token !== playbackToken) return;
      if (index >= chunks.length) {
        finish("Description complete.");
        return;
      }
      const utterance = new SpeechSynthesisUtterance(chunks[index++]);
      // Retain the active utterance until it ends.
      activeUtterance = utterance;
      utterance.lang = voice?.lang || "en-US";
      if (voice) utterance.voice = voice;
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.volume = options.mixable ? 0.65 : 1;
      utterance.onstart = () => {
        if (token !== playbackToken) return;
        clearTimeout(speechStartTimer);
        speechStartTimer = null;
      };
      utterance.onend = speakNext;
      utterance.onerror = () => finish("Spoken playback could not finish. Please try again.", true);
      speechStartTimer = setTimeout(() => {
        finish("The device voice did not start. Please try again.", true);
      }, 8000);
      try {
        // Keep the first speak call inside the user's click, without waiting
        // for a download or an asynchronously populated voice list.
        synth.speak(utterance);
        if (synth.paused) synth.resume();
      } catch {
        finish("Spoken playback could not start. Please try again.", true);
      }
    };
    statusMessage(statusNode, `Reading description for ${label}.`);
    speakNext();
  }

  function bindDescriptionButton(button, getBusiness, audioId, statusNode, idleLabel, stopLabel, { directory = false } = {}) {
    let playing = false;
    function setState(nextPlaying) {
      playing = nextPlaying;
      const business = getBusiness();
      const label = playing ? stopLabel : idleLabel;
      button.textContent = label;
      button.setAttribute("aria-label", directory ? label : business ? label + " for " + business.name : label);
    }
    function start() {
      const business = getBusiness();
      if (!business || button.disabled) return;
      setState(true);
      const audio = document.getElementById(audioId);
      startSpeech(business.description || business.spokenSummary || business.summary,
        business.name, statusNode, {
          audioElement: directory && !descriptionAudioUrl(business) ? null : audio,
          resumeAudio: directory,
          mixable: directory,
          onFinish: () => setState(false),
        });
    }
    button.addEventListener("click", () => {
      if (!getBusiness() || button.getAttribute("aria-disabled") === "true") return;
      if (playing) {
        const canResume = directory && !!activeAudio;
        cancelPlayback({ resetAudio: !canResume });
        setState(false);
        statusMessage(statusNode, canResume ? "Description paused." : "Description stopped.");
        return;
      }
      start();
    });
    const reset = () => setState(false);
    reset.start = start;
    reset.isPlaying = () => playing;
    return reset;
  }

  function quickContactActionLinks(business) {
    const links = [];
    const contact = business.contact || {};
    const name = business.name || "this business";
    const phone = phoneHref(contact.phone);
    const text = phoneHref(contact.text);

    if (phone) {
      links.push(`<a class="btn btn-primary" href="tel:${escapeHtml(phone)}" aria-label="Call ${escapeHtml(name)}">Call</a>`);
    }
    if (contact.email) {
      links.push(`<a class="btn" href="mailto:${escapeHtml(contact.email)}" aria-label="Email ${escapeHtml(name)}">Email</a>`);
    }
    if (text) {
      links.push(`<a class="btn" href="sms:${escapeHtml(text)}" aria-label="Text ${escapeHtml(name)}">Text</a>`);
    }
    links.push(`<a class="btn" href="business-profile.html?business=${encodeURIComponent(business.id)}" aria-label="More information about ${escapeHtml(name)}">More information</a>`);
    return links.join("");
  }

  function listingSpotlight(business) {
    const categories = (business.categories || [])
      .slice(0, 2)
      .map((item) => `<span class="badge">${escapeHtml(item)}</span>`)
      .join("");
    const featured = business.featured?.enabled ? '<span class="badge featured-badge">Featured</span>' : "";
    const remote = business.location?.remoteAvailable ? '<span class="badge">Remote available</span>' : "";
    const services = (business.services || []).slice(0, 3);
    const extraServices = Math.max(0, (business.services || []).length - services.length);
    const serviceText = services.map(escapeHtml).join(", ");
    const serviceSuffix = extraServices ? `, and ${extraServices} more` : "";
    const place = locationLabel(business.location) || business.location?.serviceArea || "Location not specified";

    return `
      <article class="panel spotlight-card" aria-labelledby="business-${escapeHtml(business.id)}">
        <div class="badge-row">${featured}<span class="badge">${escapeHtml(business.listingType)}</span>${categories}${remote}</div>
        <h3 id="business-${escapeHtml(business.id)}" tabindex="-1">${escapeHtml(business.name)}</h3>
        <p class="business-location">${escapeHtml(place)}</p>
        <p class="listing-summary">${escapeHtml(business.summary)}</p>
        <p class="service-preview"><strong>Services:</strong> ${serviceText}${serviceSuffix}</p>
        <div class="quick-contact-actions" aria-label="Contact and information options for ${escapeHtml(business.name)}">
          ${quickContactActionLinks(business)}
        </div>
        ${descriptionAudioPlayer(business, "directoryDescriptionAudio", { linkOnly: true })}
        <p class="verification-note">Verified by ETIB on ${escapeHtml(formatDate(business.lastVerified))}.</p>
      </article>
    `;
  }

  function initializeDirectory() {
    const root = document.querySelector("[data-directory-app]");
    if (!root) return;

    const form = document.getElementById("directorySearchForm");
    const queryField = document.getElementById("search");
    const queryLabel = document.getElementById("queryLabel");
    const searchButton = document.getElementById("searchDirectory");
    const searchHeading = document.getElementById("search-heading");
    const resultsHeading = document.getElementById("results-heading");
    const listingNavigator = document.getElementById("listingNavigator");
    const resetButton = document.getElementById("resetFilters");
    const directoryTabs = [...document.querySelectorAll("[data-directory-group]")];
    const results = document.getElementById("directoryResults");
    const resultCount = document.getElementById("resultCount");
    const catalogSummary = document.getElementById("catalogSummary");
    const previousButton = document.getElementById("previousBusiness");
    const previewButton = document.getElementById("previewListing");
    const nextButton = document.getElementById("nextBusiness");
    const speechStatus = document.getElementById("directorySpeechStatus");
    const directoryAudio = document.getElementById("directoryDescriptionAudio");
    const pageSize = 24;
    let listings = [];
    let currentPage = 1;
    let totalPages = 1;
    let totalListings = 0;
    let currentIndex = 0;
    let currentBusiness = null;
    let searchController;
    let loadingResults = false;
    let directoryGroup = "business";

    const initialParameters = new URLSearchParams(window.location.search);
    directoryGroup = initialParameters.get("group") === "media" ? "media" : "business";
    queryField.value = initialParameters.get("q") || "";

    function updateAddressBar() {
      const parameters = new URLSearchParams();
      if (queryField.value.trim()) parameters.set("q", queryField.value.trim());
      if (directoryGroup === "media") parameters.set("group", "media");
      const search = parameters.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
    }

    const resetPreviewButton = bindDescriptionButton(
      previewButton, () => currentBusiness, "directoryDescriptionAudio", speechStatus, "Play", "Pause", { directory: true }
    );

    function stopDirectoryPreview() {
      cancelPlayback();
      resetPreviewButton();
      statusMessage(speechStatus, "");
    }

    function renderCurrentBusiness({ focusStatus = false, continuePlayback = false } = {}) {
      stopDirectoryPreview();
      const media = directoryGroup === "media";
      const listingType = media ? "media listing" : "business listing";
      const audioUrl = currentBusiness && descriptionAudioUrl(currentBusiness);
      if (audioUrl) {
        if (directoryAudio.getAttribute("src") !== audioUrl) directoryAudio.src = audioUrl;
        else if (directoryAudio.readyState) directoryAudio.currentTime = 0;
      } else if (directoryAudio.hasAttribute("src")) {
        directoryAudio.removeAttribute("src");
        directoryAudio.load();
      }

      if (!currentBusiness) {
        results.innerHTML = `
          <div class="panel empty-state">
            <h3>No matching ${listingType}s</h3>
            <p>Try another search or clear it to browse this section.</p>
          </div>
        `;
        statusMessage(resultCount, `No verified ${listingType}s found.`);
        previousButton.disabled = true;
        previewButton.disabled = true;
        nextButton.disabled = true;
        if (focusStatus) resultCount.focus();
        return;
      }

      const absolutePosition = ((currentPage - 1) * pageSize) + currentIndex + 1;
      const searchDescription = queryField.value.trim() ? " matching your search" : "";
      results.innerHTML = listingSpotlight(currentBusiness);
      statusMessage(
        resultCount,
        `Showing ${listingType} ${absolutePosition} of ${totalListings}${searchDescription}: ${currentBusiness.name}.`
      );
      previousButton.disabled = totalListings <= 1;
      nextButton.disabled = totalListings <= 1;
      previewButton.disabled = !speechSupported && !descriptionAudioUrl(currentBusiness);
      previousButton.setAttribute("aria-label", "Previous");
      nextButton.setAttribute("aria-label", "Next");
      resetPreviewButton();
      if (focusStatus) resultCount.focus();
      if (continuePlayback && !previewButton.disabled) resetPreviewButton.start();
    }

    async function loadResults({ page = 1, targetIndex = 0, focusStatus = false, navigationButton = null, continuePlayback = false } = {}) {
      if (searchController) searchController.abort();
      const controller = new AbortController();
      searchController = controller;
      loadingResults = true;
      stopDirectoryPreview();
      results.setAttribute("aria-busy", "true");
      results.innerHTML = '<div class="panel empty-state"><p>Loading listings.</p></div>';
      statusMessage(resultCount, "Loading listings.");
      const navigationControls = [previousButton, previewButton, nextButton];
      for (const button of navigationControls) {
        if (navigationButton) button.setAttribute("aria-disabled", "true");
        else button.disabled = true;
      }

      const parameters = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        group: directoryGroup
      });
      if (queryField.value.trim()) parameters.set("q", queryField.value.trim());

      try {
        const output = await api(`/listings?${parameters.toString()}`, { signal: controller.signal });
        if (searchController !== controller) return;
        listings = output.listings || [];
        currentPage = output.pagination.page;
        totalPages = output.pagination.totalPages;
        totalListings = output.pagination.total;
        currentIndex = listings.length
          ? Math.min(Math.max(0, targetIndex), listings.length - 1)
          : 0;
        currentBusiness = listings[currentIndex] || null;
        updateAddressBar();
        renderCurrentBusiness({ focusStatus, continuePlayback });
      } catch (error) {
        if (error.name === "AbortError" || searchController !== controller) return;
        listings = [];
        currentBusiness = null;
        results.innerHTML = `
          <div class="panel empty-state">
            <h3>The directory could not load</h3>
            <p>Please try again. If the problem continues, contact ETIB.</p>
          </div>
        `;
        statusMessage(resultCount, error.message, true);
        if (navigationButton && document.activeElement === navigationButton) resultCount.focus();
        previousButton.disabled = true;
        previewButton.disabled = true;
        nextButton.disabled = true;
      } finally {
        if (searchController === controller) {
          loadingResults = false;
          navigationControls.forEach((button) => button.removeAttribute("aria-disabled"));
          results.setAttribute("aria-busy", "false");
        }
      }
    }

    function navigate(direction) {
      if (loadingResults || totalListings <= 1 || !currentBusiness) return;
      const continuePlayback = resetPreviewButton.isPlaying();

      if (direction === "next") {
        if (currentIndex < listings.length - 1) {
          currentIndex += 1;
          currentBusiness = listings[currentIndex];
          renderCurrentBusiness({ continuePlayback });
          return;
        }
        const nextPage = currentPage < totalPages ? currentPage + 1 : 1;
        loadResults({ page: nextPage, targetIndex: 0, navigationButton: nextButton, continuePlayback });
        return;
      }

      if (currentIndex > 0) {
        currentIndex -= 1;
        currentBusiness = listings[currentIndex];
        renderCurrentBusiness({ continuePlayback });
        return;
      }
      const previousPage = currentPage > 1 ? currentPage - 1 : totalPages;
      loadResults({ page: previousPage, targetIndex: pageSize - 1, navigationButton: previousButton, continuePlayback });
    }

    async function loadOptions() {
      try {
        const options = await api("/directory-options");
        const count = options.businessCount || 0;
        catalogSummary.textContent = `${count} verified listing${count === 1 ? "" : "s"} available. Catalog updated ${formatDate(options.catalogUpdated)}.`;
      } catch {
        catalogSummary.textContent = "Search the verified ETIB directory.";
      }
    }

    function updateDirectoryTabs() {
      const media = directoryGroup === "media";
      searchHeading.textContent = media ? "Find podcasts and media" : "Find businesses and organizations";
      searchButton.textContent = "Search";
      queryLabel.textContent = media ? "Podcast, media outlet, or topic" : "Business, service, or location";
      queryField.placeholder = media ? "Example: interviews or radio" : "Example: advocacy or New York";
      resultsHeading.textContent = media ? "Media listing" : "Business listing";
      listingNavigator.setAttribute("aria-label", media ? "Browse media listings" : "Browse business listings");
      directoryTabs.forEach((tab) => {
        const selected = tab.dataset.directoryGroup === directoryGroup;
        tab.classList.toggle("is-active", selected);
        tab.setAttribute("aria-pressed", String(selected));
      });
    }

    directoryTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        const nextGroup = tab.dataset.directoryGroup === "media" ? "media" : "business";
        if (nextGroup === directoryGroup) return;
        directoryGroup = nextGroup;
        updateDirectoryTabs();
        loadResults({ page: 1, targetIndex: 0 });
      });
    });
    updateDirectoryTabs();

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      loadResults({ page: 1, targetIndex: 0, focusStatus: true });
    });

    resetButton.addEventListener("click", () => {
      form.reset();
      loadResults({ page: 1, targetIndex: 0, focusStatus: true });
    });

    previousButton.addEventListener("click", () => {
      navigate("previous");
    });

    nextButton.addEventListener("click", () => {
      navigate("next");
    });

    loadOptions();
    loadResults({ page: 1, targetIndex: 0 });
  }

  function definitionItem(term, description) {
    if (!description) return "";
    return `<div><dt>${escapeHtml(term)}</dt><dd>${escapeHtml(description)}</dd></div>`;
  }

  function initializeBusinessProfile() {
    const title = document.getElementById("profileTitle");
    if (!title) return;

    const parameters = new URLSearchParams(window.location.search);
    const identifier = parameters.get("business") || parameters.get("id");
    const tagline = document.getElementById("profileTagline");
    const badges = document.getElementById("profileBadges");
    const status = document.getElementById("profileStatus");
    const details = document.getElementById("profileDetails");
    const contactPanel = document.getElementById("profileContact");
    const verification = document.getElementById("verificationText");
    const correctionLink = document.getElementById("correctionLink");
    const listenButton = document.getElementById("listenProfile");
    const speechStatus = document.getElementById("speechStatus");
    let business;

    if (!identifier) {
      title.textContent = "Business not selected";
      tagline.textContent = "Return to the directory and choose a business.";
      statusMessage(status, "No business identifier was provided.", true);
      details.innerHTML = '<h2>Business unavailable</h2><p><a href="index.html">Return to directory search</a>.</p>';
      contactPanel.innerHTML = "<h2>Contact the business</h2><p>No business was selected.</p>";
      return;
    }

    listenButton.hidden = !speechSupported;
    const resetListenButton = bindDescriptionButton(
      listenButton, () => business, "profileDescriptionAudio", speechStatus, "Hear description", "Stop description"
    );

    api(`/listings/${encodeURIComponent(identifier)}`)
      .then((output) => {
        business = output.business;
        listenButton.hidden = !speechSupported && !descriptionAudioUrl(business);
        const audioPanel = document.getElementById("profileDescriptionAudioPanel");
        if (audioPanel) audioPanel.innerHTML = descriptionAudioPlayer(business, "profileDescriptionAudio");
        document.title = `${business.name} | ETIB Community Connect`;
        const descriptionMeta = document.querySelector('meta[name="description"]');
        if (descriptionMeta) descriptionMeta.content = business.summary;
        title.textContent = business.name;
        tagline.textContent = business.summary;
        badges.innerHTML = [
          business.featured?.enabled ? '<span class="badge featured-badge">Featured</span>' : "",
          `<span class="badge">${escapeHtml(business.listingType)}</span>`,
          ...business.categories.map((category) => `<span class="badge">${escapeHtml(category)}</span>`),
          business.location.remoteAvailable ? '<span class="badge">Remote available</span>' : ""
        ].join("");
        resetListenButton();
        listenButton.disabled = false;
        statusMessage(status, "Verified business profile loaded.");

        const serviceItems = business.services.map((service) => `<li>${escapeHtml(service)}</li>`).join("");
        const remoteSection = business.location.remoteDetails
          ? `<h2>Remote service details</h2><p>${escapeHtml(business.location.remoteDetails)}</p>`
          : "";
        const inPersonSection = business.location.inPersonNotes
          ? `<h2>In-person information</h2><p>${escapeHtml(business.location.inPersonNotes)}</p>`
          : "";
        const certificationSection = business.certifications.length
          ? `<h2>Certifications</h2><ul>${business.certifications.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
          : "";
        const testimonialSection = business.testimonial
          ? `<h2>Published testimonial</h2><blockquote>${escapeHtml(business.testimonial)}</blockquote>`
          : "";

        details.innerHTML = `
          <h2>About this business</h2>
          <p>${escapeHtml(business.description)}</p>
          <h2>Services</h2>
          <ul>${serviceItems}</ul>
          <h2>How this business supports the blind and visually impaired community</h2>
          <p>${escapeHtml(business.blindCommunitySupport)}</p>
          <h2>Accessibility details</h2>
          <p>${escapeHtml(business.accessibility)}</p>
          ${remoteSection}
          ${inPersonSection}
          ${certificationSection}
          ${testimonialSection}
        `;

        const socialLinks = business.contact.socialLinks
          .map((item) => {
            const url = safeWebsiteUrl(item.url);
            return url ? `<li><a href="${escapeHtml(url)}">${escapeHtml(item.label)}</a></li>` : "";
          })
          .join("");
        const socialSection = socialLinks ? `<h3>Social links</h3><ul>${socialLinks}</ul>` : "";
        contactPanel.innerHTML = `
          <h2>Contact the business</h2>
          <p><strong>Preferred method:</strong> ${escapeHtml(business.contact.preferredMethod)}</p>
          ${business.contact.name ? `<p><strong>Public contact:</strong> ${escapeHtml(business.contact.name)}</p>` : ""}
          <div class="contact-actions">${contactActionLinks(business, { includeLabels: true })}</div>
          <h3>Location and availability</h3>
          <dl class="profile-facts">
            ${definitionItem("Location", locationLabel(business.location))}
            ${definitionItem("Service area", business.location.serviceArea)}
            ${definitionItem("Remote service", business.location.remoteAvailable ? "Available" : "Not listed as available")}
            ${definitionItem("Hours", business.hours)}
            ${definitionItem("Languages", business.languages.join(", "))}
          </dl>
          ${socialSection}
        `;

        verification.textContent = `ETIB last verified this listing on ${formatDate(business.lastVerified)}.`;
        const correctionSubject = `ETIB directory correction: ${business.name}`;
        const correctionBody = `Business: ${business.name}\nProfile: ${window.location.href}\n\nPlease describe the information that should be reviewed:\n`;
        correctionLink.href = `mailto:etib@eventhoughimblind.com?subject=${encodeURIComponent(correctionSubject)}&body=${encodeURIComponent(correctionBody)}`;
      })
      .catch((error) => {
        title.textContent = "Business not found";
        tagline.textContent = "This listing is unavailable or no longer active.";
        statusMessage(status, error.message, true);
        details.innerHTML = '<h2>Business unavailable</h2><p><a href="index.html">Return to directory search</a>.</p>';
        contactPanel.innerHTML = "<h2>Contact the business</h2><p>No public contact details are available.</p>";
        verification.textContent = "Contact ETIB if you believe this listing should be available.";
      });
  }

  document.querySelectorAll("[data-current-year]").forEach((node) => {
    node.textContent = String(new Date().getFullYear());
  });

  initializeDirectory();
  initializeBusinessProfile();
})();
