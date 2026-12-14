const tutorialModal = document.getElementById('tutorial-modal');
const closeBtn = document.getElementById('close-tutorial-modal');
const prevBtn = document.getElementById('prev-step');
const nextBtn = document.getElementById('next-step');
const stepIndicator = document.getElementById('step-indicator');
const tutorialDotsContainer = document.getElementById('tutorial-dots');
const dontShowAgainBtn = document.getElementById('dont-show-again');
const tutorialSteps = document.querySelectorAll('.tutorial-step');
let currentStep = 0;

function renderDots() {
  if (!tutorialDotsContainer) return;
  tutorialDotsContainer.innerHTML = '';
  tutorialSteps.forEach((_, i) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = `tutorial-dot${i === currentStep ? ' active' : ''}`;
    dot.setAttribute('aria-label', `Ir al paso ${i + 1}`);
    dot.setAttribute('aria-selected', String(i === currentStep));
    dot.addEventListener('click', () => {
      currentStep = i;
      showStep(currentStep);
    });
    tutorialDotsContainer.appendChild(dot);
  });
}

function showStep(index) {
  tutorialSteps.forEach((step, i) => {
    step.style.display = i === index ? 'block' : 'none';
  });
  stepIndicator.textContent = `${index + 1} / ${tutorialSteps.length}`;
  prevBtn.disabled = index === 0;
  nextBtn.disabled = false;
  nextBtn.textContent = index === tutorialSteps.length - 1 ? '¡Listo!' : 'Siguiente';
  renderDots();
}

export function openTutorial() {
  tutorialModal.classList.remove('hidden');
  showStep(currentStep);
}

function closeTutorial() {
  tutorialModal.classList.add('hidden');
}

closeBtn.addEventListener('click', () => {
  closeTutorial();
});

tutorialModal.addEventListener('click', (e) => {
  if (e.target === tutorialModal) {
    closeTutorial();
  }
});

prevBtn.addEventListener('click', () => {
  if (currentStep > 0) {
    currentStep--;
    showStep(currentStep);
  }
});

nextBtn.addEventListener('click', () => {
  if (currentStep < tutorialSteps.length - 1) {
    currentStep++;
    showStep(currentStep);
  } else {
    closeTutorial();
  }
});

dontShowAgainBtn.addEventListener('click', () => {
  localStorage.setItem('hideTutorial', 'true');
  closeTutorial();
});

document.addEventListener('keydown', (e) => {
  if (tutorialModal.classList.contains('hidden')) return;
  if (e.key === 'Escape') {
    closeTutorial();
  } else if (e.key === 'ArrowRight') {
    if (currentStep < tutorialSteps.length - 1) {
      currentStep++;
      showStep(currentStep);
    }
  } else if (e.key === 'ArrowLeft') {
    if (currentStep > 0) {
      currentStep--;
      showStep(currentStep);
    }
  }
});

const helpButton = document.getElementById('help-button');
if (helpButton) {
  helpButton.addEventListener('click', () => {
    currentStep = 0;
    openTutorial();
  });
}
