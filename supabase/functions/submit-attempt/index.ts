import { admin, identity, cors, reply } from "../_shared.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const { profile } = await identity(req);
    if (profile.role !== "student") throw new Error("Student access only");

    const { test_id, attempt_id, answers, auto } = await req.json();
    if (!test_id || !attempt_id || !answers || typeof answers !== "object" || Array.isArray(answers)) {
      throw new Error("Invalid submission");
    }

    const { data: attempt, error: attemptError } = await admin.from("attempts")
      .select("*")
      .eq("id", attempt_id)
      .eq("student_id", profile.id)
      .eq("test_id", test_id)
      .eq("status", "in_progress")
      .single();
    if (attemptError || !attempt) throw new Error("Attempt is not active");

    const { data: test, error: testError } = await admin.from("tests")
      .select("*").eq("id", test_id).single();
    if (testError || !test) throw new Error("Assessment not found");

    const elapsed = Date.now() - new Date(attempt.started_at).getTime();
    if (elapsed > test.duration_minutes * 60000 + 30000) throw new Error("Assessment time has expired");

    // Fetch the complete paper so unanswered questions are also saved.
    const { data: questions, error: questionError } = await admin.from("questions")
      .select("id,topic,prompt,options,correct_option,explanation,marks")
      .eq("test_id", test_id)
      .eq("is_active", true)
      .order("created_at", { ascending: true });
    if (questionError) throw questionError;
    if (!questions?.length) throw new Error("No active questions found");

    let score = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;
    const topicMap: Record<string, any> = {};
    const answerRows = [];
    const review = [];

    for (const q of questions) {
      const raw = answers[q.id];
      const valid = raw !== undefined && raw !== null &&
        Number.isInteger(Number(raw)) && Number(raw) >= 0 && Number(raw) <= 3;
      const selected = valid ? Number(raw) : null;
      const isCorrect = selected !== null && selected === q.correct_option;
      const awarded = isCorrect ? q.marks : 0;
      score += awarded;

      topicMap[q.topic] ??= { topic: q.topic, correct: 0, total: 0, questions: 0 };
      topicMap[q.topic].total += q.marks;
      topicMap[q.topic].questions += 1;

      if (isCorrect) {
        correctCount++;
        topicMap[q.topic].correct += awarded;
      } else if (selected !== null) {
        incorrectCount++;
      } else {
        unansweredCount++;
      }

      answerRows.push({
        attempt_id,
        question_id: q.id,
        selected_option: selected,
        is_correct: isCorrect,
        marks_awarded: awarded,
      });

      review.push({
        question_id: q.id,
        topic: q.topic,
        prompt: q.prompt,
        options: q.options,
        selected_option: selected,
        correct_option: q.correct_option,
        is_correct: isCorrect,
        explanation: q.explanation,
        marks: q.marks,
        marks_awarded: awarded,
      });
    }

    // Save one record per question, including unanswered questions.
    const { error: answerError } = await admin.from("attempt_answers").insert(answerRows);
    if (answerError) throw answerError;

    const submittedAt = new Date().toISOString();
    const { data: updated, error: updateError } = await admin.from("attempts")
      .update({
        score,
        submitted_at: submittedAt,
        status: auto ? "expired" : "submitted",
      })
      .eq("id", attempt_id)
      .eq("student_id", profile.id)
      .eq("status", "in_progress")
      .select("id")
      .maybeSingle();
    if (updateError) throw updateError;
    if (!updated) throw new Error("This assessment has already been submitted");

    const topicAnalysis = Object.values(topicMap).map((t: any) => ({
      ...t,
      percent: t.total ? Math.round(t.correct / t.total * 100) : 0,
    }));

    return reply({
      success: true,
      saved: true,
      assessment: test.title,
      subject: test.subject,
      score,
      total_marks: test.total_marks,
      percentage: Math.round(score / (test.total_marks || 1) * 100),
      correct_count: correctCount,
      incorrect_count: incorrectCount,
      unanswered_count: unansweredCount,
      total_questions: questions.length,
      started_at: attempt.started_at,
      submitted_at: submittedAt,
      time_taken_seconds: Math.floor(elapsed / 1000),
      topic_analysis: topicAnalysis,
      review,
    });
  } catch (e) {
    console.error("Submission error:", e);
    return reply({ error: e instanceof Error ? e.message : "Submission failed" }, 400);
  }
});
