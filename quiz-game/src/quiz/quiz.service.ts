import {
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateQuizGameInput } from './dto/create-quiz.input';
import { UpdateQuizGameInput } from './dto/update-quiz.input';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom } from 'rxjs';
import { InjectFluentFfmpeg, Ffmpeg } from '@mrkwskiti/fluent-ffmpeg-nestjs';
import { OpenAIService } from '../openai/openai.service';

@Injectable()
export class QuizGameService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject('VOUCHER_SERVICE') private readonly voucherClient: ClientProxy,
    private readonly openaiService: OpenAIService,
    @InjectFluentFfmpeg() private readonly ffmpeg: Ffmpeg,
  ) {}

  async create(createQuizGameInput: CreateQuizGameInput) {
    try {
      return await this.prisma.quizGame.create({
        data: createQuizGameInput,
      });
    } catch (error) {
      throw new InternalServerErrorException('Error creating quiz game');
    }
  }

  async findAll(limit?: number, offset?: number) {
    try {
      const quizGames = await this.prisma.quizGame.findMany({
        where: { isDeleted: false },
        include: {
          questions: {
            include: {
              quizGameQuestion: {
                include: {
                  answers: true,
                },
              },
            },
          },
        },
        take: limit ?? undefined,
        skip: offset ?? undefined,
      });

      const flattenedQuizGames = quizGames.map((quizGame) => ({
        ...quizGame,
        questions: quizGame.questions.map((mapping) => ({
          id: mapping.quizGameQuestion.id,
          content: mapping.quizGameQuestion.content,
          images: mapping.quizGameQuestion.images,
          correctAnswerId: mapping.quizGameQuestion.correctAnswerId,
          quizGameId: quizGame.id,
          answers: mapping.quizGameQuestion.answers.map((answer) => ({
            id: answer.id,
            content: answer.content,
            image: answer.image,
            isDeleted: answer.isDeleted,
          })),
        })),
      }));

      return flattenedQuizGames;
    } catch (error) {
      throw new InternalServerErrorException('Error finding quiz games');
    }
  }

  async findOne(id: number) {
    try {
      const quizGame = await this.prisma.quizGame.findUnique({
        where: { id: id, isDeleted: false },
        include: {
          questions: {
            include: {
              quizGameQuestion: {
                include: {
                  answers: true,
                },
              },
            },
          },
        },
      });

      if (!quizGame) {
        throw new NotFoundException('Quiz game not found');
      }

      const flattenedQuestions = quizGame.questions.map((mapping) => ({
        id: mapping.quizGameQuestion.id,
        content: mapping.quizGameQuestion.content,
        images: mapping.quizGameQuestion.images,
        correctAnswerId: mapping.quizGameQuestion.correctAnswerId,
        quizGameId: quizGame.id,
        answers: mapping.quizGameQuestion.answers.map((answer) => ({
          id: answer.id,
          content: answer.content,
          image: answer.image,
          isDeleted: answer.isDeleted,
        })),
      }));

      return {
        ...quizGame,
        questions: flattenedQuestions,
      };
    } catch (error) {
      throw new InternalServerErrorException('Error finding quiz game');
    }
  }

  async update(id: number, updateQuizGameInput: UpdateQuizGameInput) {
    try {
      return await this.prisma.quizGame.update({
        where: { id: id, isDeleted: false },
        data: updateQuizGameInput,
      });
    } catch (error) {
      throw new InternalServerErrorException('Error updating quiz game');
    }
  }

  async remove(id: number) {
    try {
      return await this.prisma.quizGame.update({
        where: { id },
        data: { isDeleted: true },
      });
    } catch (error) {
      throw new InternalServerErrorException('Error removing quiz game');
    }
  }

  async assignQuestionsToQuizGame(quizGameId: number, questionIds: number[]) {
    try {
      const quizGame = await this.prisma.quizGame.findUnique({
        where: { id: quizGameId, isDeleted: false },
      });

      if (!quizGame) {
        throw new NotFoundException('Quiz game not found');
      }

      const questions = await this.prisma.quizGameQuestion.findMany({
        where: { id: { in: questionIds }, isDeleted: false },
      });

      if (questions.length !== questionIds.length) {
        throw new NotFoundException('One or more questions not found');
      }

      const result =
        await this.prisma.quizGameQuestionToQuizGameMapping.createMany({
          data: questionIds.map((questionId) => ({
            quizGameId,
            quizQuestionId: questionId,
          })),
          skipDuplicates: true,
        });

      return result.count > 0;
    } catch (error) {
      throw new InternalServerErrorException(
        'Error assigning questions to quiz game',
      );
    }
  }

  async removeQuestionFromQuizGame(quizGameId: number, questionId: number) {
    try {
      const quizGame = await this.prisma.quizGame.findUnique({
        where: { id: quizGameId, isDeleted: false },
      });

      if (!quizGame) {
        throw new NotFoundException('Quiz game not found');
      }

      const question = await this.prisma.quizGameQuestion.findUnique({
        where: { id: questionId, isDeleted: false },
      });

      if (!question) {
        throw new NotFoundException('Question not found');
      }

      await this.prisma.quizGameQuestionToQuizGameMapping.deleteMany({
        where: {
          quizGameId,
          quizQuestionId: questionId,
        },
      });

      return { message: 'Question removed from quiz game' };
    } catch (error) {
      throw new InternalServerErrorException(
        'Error removing question from quiz game',
      );
    }
  }

  async assignVoucherForWinnerUser(quizGameId: number, userId: number) {
    try {
      const quizGame = await this.prisma.quizGame.findUnique({
        where: { id: quizGameId, isDeleted: false },
        select: { eventId: true },
      });

      if (!quizGame) {
        throw new NotFoundException('Quiz game not found');
      }

      const eventId = quizGame.eventId;

      const result = await firstValueFrom(
        this.voucherClient.send(
          { cmd: 'assign_voucher_to_user' },
          { eventId, userId },
        ),
      );

      return result;
    } catch (error) {
      throw new InternalServerErrorException('Error assigning voucher');
    }
  }

  async getQuizGameById(id: number) {
    return await this.prisma.quizGame.findUnique({
      where: { id, isDeleted: false },
    });
  }

  async createVideo(id: number) {
    const questions = await this.prisma.quizGameQuestion.findMany({
      where: { quizGames: { some: { id } } },
      include: { answers: true },
    });

    const questionsAsks = [];
    const questionsAnswers = [];

    const result_audio: string[] = [];

    for (let i = 0; i < questions.length; i++) {
      const question = questions[i];
      let result = '';
      let counter = 1;
      let answer_counter = 1;

      result += `Question ${counter++}. ${question.content}`;

      const answers = await this.prisma.quizGameAnswer.findMany({
        where: { questionId: question.id },
      });

      answers.forEach((answer) => {
        // A B C D
        result += `"${answer.content}".`;
      });

      questionsAsks.push(this.generateAudio(result));

      result = '';

      const correctAnswer = answers.find(
        (answer) => answer.id === question.correctAnswerId,
      );

      const correntAnswerIndex = answers.indexOf(correctAnswer);

      result += `The correct answer is [pause] ${String.fromCharCode(
        65 + correntAnswerIndex,
      )} - ${correctAnswer.content}`;

      questionsAnswers.push(this.generateAudio(result));
    }
    // [ 'generated.1725359858443.mp3', 'generated.1725359859459.mp3' ]
    for (let i = 0; i < questionsAsks.length; i++) {
      // console.log('questionsAsks[i]', questionsAsks[i]);
      // result_audio.push(await this.openaiService.createAudio(questionsAsks[i]));
      const q = 'testA.mp3';
      const ql = this.ffmpeg()
        .addInput(q)
        .addInput('testB.mp3')
        .complexFilter(
          'aevalsrc=exprs=0:d=5[silence], [0:a] [silence] [1:a] concat=n=3:v=0:a=1[outa]',
        )
        .outputOptions(['-map [outa]'])
        .saveToFile('output.mp3')
        .run();
      // console.log('ql', ql);

      // console.log('questionsAnswers[i]', questionsAnswers[i]);
      // // result_audio.push(
      // //   await this.openaiService.createAudio(questionsAnswers[i]),
      // // );
      // const a = 'generated.1725359859459.mp3';

      // this.ffmpeg().addInput(q).addInput(a).complexFilter(
      //   'aevalsrc=exprs=0:d=5[silence], [0:a] [silence] [1:a] concat=n=3:v=0:a=1[outa]',
      // );
    }
    console.log('result_audio', result_audio);

    // ffmpeg -i a.wav -i b.wav -filter_complex "aevalsrc=exprs=0:d=5[silence], [0:a] [silence] [1:a] concat=n=3:v=0:a=1[outa]" -map "[outa]" out.mp3

    // ffmpeg join audio with each other, round each file to 10 seconds
    // this.ffmpeg()
    //   .addInput('concat:')
    //   .addInputOptions(['-t 10'])
    //   .saveToFile('output.mp3');

    return questionsAsks.join('') + questionsAnswers.join('');
  }

  generateAudio(content: string) {
    return content;
  }
}
