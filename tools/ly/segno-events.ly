%% Segno: write a LilyPond score's musical events as tab-separated lines, for tools/lilypond.ts to turn into MusicXML.
%% Included after the source file (lilypond -dinclude-settings=segno-events.ly); the output file is $SEGNO_EVENTS.
%% Each line: kind, moment (n/d), then fields. A line "score" starts each \score block.
%% Pitches are written as step (0 = C … 6 = B), alteration (in semitones, as n/d) and octave (C4 = 4), as spelled.

\version "2.24.0"

%% Old Mutopia taglines call \maintainer as a markup command, which LilyPond no longer has; an empty one lets them
%% compile (the tagline isn't used here).
#(define-markup-command (maintainer layout props) () (interpret-markup layout props ""))

#(define segno-events-port #f)

#(define (segno-out . fields)
   (if (not segno-events-port)
       (set! segno-events-port (open-file (getenv "SEGNO_EVENTS") "a")))
   (display (string-join (map (lambda (x) (if (string? x) x (ly:format "~a" x))) fields) "\t") segno-events-port)
   (newline segno-events-port)
   (force-output segno-events-port))

#(define (segno-moment context)
   (let ((m (ly:context-current-moment context)))
     (string-append
      (number->string (ly:moment-main m))
      (if (zero? (ly:moment-grace m)) "" (string-append "g" (number->string (ly:moment-grace m)))))))

#(define (segno-position context)
   (let ((p (ly:context-property context 'measurePosition)))
     (if (ly:moment? p) (number->string (ly:moment-main p)) "0")))

#(define (segno-pitch p)
   (list (ly:pitch-notename p) (number->string (* 2 (ly:pitch-alteration p))) (+ 4 (ly:pitch-octave p))))

#(define (segno-duration d)
   ;; log (0 whole, 1 half …), dots, and the length in wholes (with any tuplet factor)
   (list (ly:duration-log d) (ly:duration-dot-count d) (number->string (ly:moment-main (ly:duration->moment d)))))

#(define (segno-text m)
   (let ((s (if (markup? m) (markup->string m) (ly:format "~a" m))))
     (string-join (string-split (string-trim-both s) #\tab) " ")))

#(define (segno-dir event)
   (let ((d (ly:event-property event 'direction)))
     (if (number? d) d 0)))

#(define (segno-line context kind . rest)
   (apply segno-out kind (segno-moment context) (ly:context-property context 'currentBarNumber) (segno-position context) rest))

%% $SEGNO_STAFF, when set, keeps only the notes and staff marks of one staff: the Staff context's id ("staffA") or
%% part of its instrument name ("Trp"). Score-wide marks (time, tempo, repeats, bar lines) are always kept.
#(define (segno-wanted? context)
   (let ((want (getenv "SEGNO_STAFF")))
     (or (not want) (string-null? want)
         (let* ((staff (if (eq? (ly:context-name context) 'Staff) context (ly:context-find context 'Staff)))
                (id (and staff (ly:context-id staff)))
                (name (and staff (ly:context-property staff 'instrumentName))))
           (or (and (string? id) (string=? id want))
               (and (markup? name) (string-contains-ci (markup->string name) want)))))))

#(define (segno-staff-line context kind . rest)
   (if (segno-wanted? context) (apply segno-line context kind rest)))

#(define (segno-voice-engraver context)
   (make-engraver
    (listeners
     ((note-event engraver event)
      (let ((p (ly:event-property event 'pitch)))
        (if (ly:pitch? p)
            (apply segno-staff-line context "note"
                   (append (segno-pitch p) (segno-duration (ly:event-property event 'duration)))))))
     ((rest-event engraver event)
      (apply segno-staff-line context "rest" (segno-duration (ly:event-property event 'duration))))
     ((multi-measure-text-event engraver event)
      (segno-staff-line context "text" (segno-dir event) (segno-text (ly:event-property event 'text))))
     ((multi-measure-rest-event engraver event)
      (apply segno-staff-line context "mmrest" (segno-duration (ly:event-property event 'duration))))
     ((tie-event engraver event) (segno-staff-line context "tie"))
     ((slur-event engraver event) (segno-staff-line context "slur" (ly:event-property event 'span-direction)))
     ((phrasing-slur-event engraver event) (segno-staff-line context "slur" (ly:event-property event 'span-direction)))
     ((articulation-event engraver event)
      (segno-staff-line context "artic" (ly:event-property event 'articulation-type) (segno-dir event)))
     ((breathing-event engraver event) (segno-staff-line context "breathe"))
     ((fingering-event engraver event) (segno-staff-line context "finger" (ly:event-property event 'digit)))
     ((text-script-event engraver event)
      (segno-staff-line context "text" (segno-dir event) (segno-text (ly:event-property event 'text))))
     ((dynamic-event engraver event) (segno-staff-line context "dynamic" (ly:event-property event 'text)))
     ((crescendo-event engraver event) (segno-staff-line context "cresc" (ly:event-property event 'span-direction)))
     ((decrescendo-event engraver event) (segno-staff-line context "decresc" (ly:event-property event 'span-direction)))
     ((tuplet-span-event engraver event)
      (let ((f (ly:event-property event 'ratio)))
        (segno-staff-line context "tuplet" (ly:event-property event 'span-direction)
                    (if (number? f) (number->string f) ""))))
     ((text-span-event engraver event)
      (let* ((props (ly:context-grob-definition context 'TextSpanner))
             (details (assoc-get 'bound-details props '()))
             (left (assoc-get 'left details '()))
             (text (assoc-get 'text left #f)))
        (segno-staff-line context "span" (ly:event-property event 'span-direction) (if text (segno-text text) "")))))))

#(define (segno-score-engraver context)
   (let ((time #f) (bar #f) (repeats #f))
     (make-engraver
      ((initialize engraver) (segno-out "score" "0" "1" "0"))
      (listeners
       ;; LilyPond 2.24 and later announce repeats as events
       ((volta-repeat-start-event engraver event) (segno-line context "repeat" "start-repeat"))
       ((volta-repeat-end-event engraver event) (segno-line context "repeat" "end-repeat"))
       ((volta-span-event engraver event)
        (let ((numbers (ly:event-property event 'volta-numbers)))
          (segno-line context "volta"
                      (if (eqv? (ly:event-property event 'span-direction) STOP)
                          "#f"
                          (string-join (map number->string (if (list? numbers) numbers '())) ",")))))
       ;; marks: a rehearsal mark (its label, or "" for "\mark \default"), a segno, a coda, or words ("Fine", "D.S. al Fine")
       ((rehearsal-mark-event engraver event)
        (let* ((label (ly:event-property event 'label))
               (n (if (number? label) label (ly:context-property context 'rehearsalMark)))
               (format (ly:context-property context 'rehearsalMarkFormatter)))
          (segno-line context "mark" "rehearsal"
                      (cond ((markup? label) (segno-text label))
                            ((and (number? n) (procedure? format)) (segno-text (format n context)))
                            ((number? n) n)
                            (else "")))))
       ((segno-mark-event engraver event) (segno-line context "mark" "segno" ""))
       ((coda-mark-event engraver event) (segno-line context "mark" "coda" ""))
       ((section-label-event engraver event) (segno-line context "mark" "words" (segno-text (ly:event-property event 'text))))
       ((ad-hoc-mark-event engraver event)
        ;; a segno or coda drawn as a glyph (musicglyph "scripts.segno") comes out as its name: tools/lilypond.ts reads it
        (segno-line context "mark" "words" (segno-text (ly:event-property event 'text))))
       ((tempo-change-event engraver event)
        ;; unit (log, dots), beats a minute (or a range "120-132"), whether the number is hidden, and any words
        (let ((unit (ly:event-property event 'tempo-unit))
              (count (ly:event-property event 'metronome-count))
              (text (ly:event-property event 'text)))
          (segno-line context "tempo"
                      (if (ly:duration? unit) (ly:duration-log unit) "")
                      (if (ly:duration? unit) (ly:duration-dot-count unit) "")
                      (cond ((number? count) count) ((pair? count) (ly:format "~a-~a" (car count) (cdr count))) (else ""))
                      (if (eq? #t (ly:context-property context 'tempoHideNote)) "#t" "#f")
                      (if (null? text) "" (segno-text text))))))
      ((process-music engraver)
       (let ((t (ly:context-property context 'timeSignatureFraction)))
         (if (and (pair? t) (not (equal? t time)))
             (begin (set! time t) (segno-line context "time" (car t) (cdr t)))))
       (let ((r (ly:context-property context 'repeatCommands)))
         (if (and (pair? r) (not (eq? r repeats)))
             (begin (set! repeats r)
                    (for-each (lambda (c)
                                (cond ((symbol? c) (segno-line context "repeat" c))
                                      ((and (pair? c) (eq? (car c) 'volta))
                                       (segno-line context "volta" (if (markup? (cadr c)) (segno-text (cadr c)) (ly:format "~a" (cadr c)))))))
                              r)))))
      ((stop-translation-timestep engraver)
       (let ((b (ly:context-property context 'whichBar)))
         (if (and (string? b) (not (member b '("" "|"))))
             (segno-line context "bar" b)))))))

#(define (segno-staff-engraver context)
   (let ((clef #f))
     (make-engraver
      (listeners
       ((key-change-event engraver event)
        (let* ((alist (ly:event-property event 'pitch-alist))
               (alts (map cdr alist))
               (sharps (length (filter positive? alts)))
               (flats (length (filter negative? alts))))
          (segno-staff-line context "key" (- sharps flats)))))
      ((process-music engraver)
       (let ((g (ly:context-property context 'clefGlyph))
             (p (ly:context-property context 'clefPosition))
             (o (ly:context-property context 'clefTransposition)))
         (if (and (string? g) (not (equal? (list g p o) clef)))
             (begin (set! clef (list g p o)) (segno-staff-line context "clef" g p (if (number? o) o 0)))))))))

\layout {
  \context { \Score \consists #segno-score-engraver }
  \context { \Staff \consists #segno-staff-engraver }
  \context { \Voice \consists #segno-voice-engraver }
}
